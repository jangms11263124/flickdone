import { formatMoney } from '@/lib/format';
import { finishLabels, UNKNOWN_MATERIAL_LABEL } from './catalog-label';
import { precisionLabel } from './item-options';
import type {
  CatalogNames,
  DfmCheck,
  ItemDfm,
  ItemPrice,
  QuoteSheet,
  QuoteSheetItem,
} from '../api/quote-sheet-api';

const DECIMAL = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
const PERCENT = new Intl.NumberFormat('ko-KR', {
  style: 'percent',
  maximumFractionDigits: 0,
});

/** 품목 번호 01, 02 … (와이어프레임 05) */
export function itemNoLabel(itemNo: number) {
  return String(itemNo).padStart(2, '0');
}

/** 품목 제목 '01 bracket.stl'. 파일 이름이 없으면(삭제 등) '이름 없는 파일' */
export function itemTitle(item: Pick<QuoteSheetItem, 'itemNo' | 'file'>) {
  return `${itemNoLabel(item.itemNo)} ${item.file.name ?? '이름 없는 파일'}`;
}

/**
 * 리비전 번호 → '2번째 견적'. 고객에게 '2차'는 운영 말이라 몇 번째로 받은 견적인지 말한다
 * (docs/screens.md 5장 9번, docs/ui-rules.md 5.15 고객 상태 사전)
 */
export function revisionLabel(revisionNo: number) {
  return `${revisionNo}번째 견적`;
}

/** 06-2 반려 안내 제목 · 반려 신호 알림. 고객에게 '반려'는 운영 말이라 견적 상태 이름 '견적 불가'와 같은 뜻으로 말한다 */
export const QUOTE_REJECTED_TITLE = '견적을 드릴 수 없어요';

/** IN_REVIEW · REJECTED는 같은 주소에서 06 검토 중 · 반려 안내를 보여 준다 */
export function isReviewStatus(status: QuoteSheet['status']) {
  return status === 'IN_REVIEW' || status === 'REJECTED';
}

export type LineBreakdown = {
  unitPrice: number;
  quantity: number | null;
  /** 단가 × 수량 */
  subtotal: number | null;
  /** 수량 할인율 % (quantityDiscountRate 0.95 → 5) */
  discountPercent: number;
  /** 수량 할인 금액. 할인율로 맞출 수 없으면(수량 없음 · 운영자 수동 금액) null */
  discount: number | null;
  /** 후처리(품목당 1회 후공정비) */
  finishing: number;
  /** 품목 금액 */
  total: number;
};

/**
 * 고객 단가 내역: 단가 × 수량 − 수량 할인 + 후처리 = 품목 금액 (docs/screens.md 5장 2번).
 * 할인 금액은 응답에 없어 품목 금액에서 거꾸로 구한다. 반올림이 품목 금액에만 한 번 들어가므로(docs/pricing-formula.md)
 * 할인율로 따로 계산하면 1원이 어긋날 수 있다. 거꾸로 구한 값이 할인율과 1원 넘게 다르면(운영자가 정한 금액 등)
 * 수량 할인이라고 보이지 않는다
 */
export function lineBreakdown(
  price: ItemPrice,
  quantity: number | null,
): LineBreakdown {
  const subtotal = quantity === null ? null : price.unitPrice * quantity;
  const discount =
    subtotal === null ? null : subtotal + price.lineFixedCost - price.lineTotal;
  const byRate =
    subtotal === null ? null : subtotal * (1 - price.quantityDiscountRate);
  const consistent =
    discount !== null && byRate !== null && Math.abs(discount - byRate) <= 1;
  return {
    unitPrice: price.unitPrice,
    quantity,
    subtotal,
    discountPercent: Math.round((1 - price.quantityDiscountRate) * 1000) / 10,
    discount: consistent ? discount : null,
    finishing: price.lineFixedCost,
    total: price.lineTotal,
  };
}

/** WARN 규칙 수 (고객 배지 '경고 3') */
export function warnCount(dfm: ItemDfm) {
  return dfm.checks.filter((check) => check.verdict === 'WARN').length;
}

/**
 * WARN 규칙이 있고 모두 주문 동의가 필요 없음(ackRequired=false). 고객 품목 배지를 '경고' 대신 '안내'로 둔다.
 * WARN 규칙이 하나도 없으면(판정만 WARN) 근거가 없어 false, 그대로 '경고' (S15P31D110-368)
 */
export function dfmNoticeOnly(dfm: ItemDfm) {
  const warns = dfm.checks.filter((check) => check.verdict === 'WARN');
  return warns.length > 0 && warns.every((check) => !check.ackRequired);
}

type DfmRuleNames = Record<DfmCheck['ruleCode'], string>;

/** 고객 화면 이름. 전문 용어 대신 고객 말로 쓴다 (QA #38, S15P31D110-389) */
const CUSTOMER_DFM_RULE_NAMES: DfmRuleNames = {
  BUILD_VOLUME: '장비 크기',
  MESH_ERROR: '파일 형상',
  MIN_WALL: '최소 벽 두께',
  MIN_FEATURE: '가는 돌출부',
  OVERHANG: '아래로 기울어진 면',
  ENCLOSED_CAVITY: '막힌 내부 공간',
};

/** 운영자 화면 이름. 제작 담당자가 쓰는 용어 그대로 둔다 */
const OPERATOR_DFM_RULE_NAMES: DfmRuleNames = {
  BUILD_VOLUME: '빌드 사이즈',
  MESH_ERROR: '메시 오류',
  MIN_WALL: '최소 벽 두께',
  MIN_FEATURE: '미세 피처',
  OVERHANG: '과다 서포트',
  ENCLOSED_CAVITY: '밀폐 공동',
};

// 길이(mm) 규칙. OVERHANG은 비율(0~1), 나머지는 단위 없이 숫자만 (docs/pricing-formula.md DFM 규칙)
const MM_RULES = new Set<string>(['MIN_WALL', 'MIN_FEATURE']);

function knownDfmRuleName(names: DfmRuleNames, ruleCode: string) {
  return Object.hasOwn(names, ruleCode)
    ? names[ruleCode as DfmCheck['ruleCode']]
    : null;
}

/** 고객 화면의 DFM 규칙 이름. 명세에 없는 규칙은 코드 대신 '기타 제작 검사' */
export function dfmRuleName(ruleCode: string) {
  return (
    knownDfmRuleName(CUSTOMER_DFM_RULE_NAMES, ruleCode) ?? '기타 제작 검사'
  );
}

/** 운영자 화면의 DFM 규칙 이름. 명세에 없는 규칙은 코드 그대로 */
export function operatorDfmRuleName(ruleCode: string) {
  return knownDfmRuleName(OPERATOR_DFM_RULE_NAMES, ruleCode) ?? ruleCode;
}

function formatDfmValue(ruleCode: string, value: number) {
  if (ruleCode === 'OVERHANG') return PERCENT.format(value);
  if (MM_RULES.has(ruleCode)) return `${DECIMAL.format(value)} mm`;
  return DECIMAL.format(value);
}

/**
 * 규칙의 측정값 · 기준값 문구 ('측정 41% · 기준 30%'). 둘 다 없으면 null.
 * 세 값만 쓰므로 견적서 응답과 검토 큐 응답(explanation이 null일 수 있음)이 같이 쓴다
 */
export function dfmMeasureText({
  ruleCode,
  measured,
  threshold,
}: Pick<DfmCheck, 'ruleCode' | 'measured' | 'threshold'>) {
  const parts = [
    measured === null ? null : `측정 ${formatDfmValue(ruleCode, measured)}`,
    threshold === null ? null : `기준 ${formatDfmValue(ruleCode, threshold)}`,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

// 있다(1) · 없다(0)로 재는 규칙. 숫자로 보이면 '측정 0 · 기준 0'이 되어 판정 · 설명으로만 알린다 (BE dfm-rules.ts checkCavity)
const PRESENCE_RULES = new Set<string>(['ENCLOSED_CAVITY']);

/**
 * 고객 화면(05 · 05-3 · 06)의 측정값 · 기준값 문구. 있다 · 없다로 재는 규칙(밀폐 공동)은 null.
 * 운영 검토 큐는 값을 그대로 보도록 dfmMeasureText를 쓴다
 */
export function customerMeasureText(
  check: Pick<DfmCheck, 'ruleCode' | 'measured' | 'threshold'>,
) {
  return PRESENCE_RULES.has(check.ruleCode) ? null : dfmMeasureText(check);
}

/** 판정은 제작 어려움인데 그 규칙이 응답에 없을 때 (BE 판정상 생기지 않지만 '문제 없음'으로 보이지 않게, docs/ui-rules.md 5.12) */
export const DFM_FAIL_UNLISTED = '제작이 어려운 부분이 있어요.';

/** 품목마다 DFM 설명과 출처를 한 줄씩 이은 글 (설명이 바뀌었는지 비교용) */
function explanationsText(quote: QuoteSheet) {
  return quote.items
    .flatMap((item) =>
      item.dfm.checks.map(
        (check) =>
          `${item.itemNo}:${check.ruleCode}:${check.explanationSource}:${check.explanation}`,
      ),
    )
    .join('\n');
}

/**
 * 같은 상태 · 같은 차수에서 DFM 설명만 새로 왔는지 (견적 확정 뒤 기본 문구가 AI 문구로 바뀜, docs/api.md 5장 'DFM 설명 출처').
 * 상태 · 차수가 바뀐 신호(검토 결과 · 만료 등)면 false. 05는 이때만 읽던 위치를 지키고, 05-3은 이때만 받는다
 */
export function explanationsUpdated(current: QuoteSheet, next: QuoteSheet) {
  return (
    current.status === next.status &&
    current.revisionNo === next.revisionNo &&
    explanationsText(current) !== explanationsText(next)
  );
}

/** 품목 조건 문구: 재질 · 고른 후공정(기본 후공정 제외) · 고정밀 출력(골랐을 때만) */
export function itemConditions(
  options: QuoteSheetItem['options'],
  names: CatalogNames | null,
) {
  // 이름을 못 찾으면 코드 대신 대체 문구 (catalog-label.ts)
  const material = options.materialCode
    ? (names?.materials.get(options.materialCode) ?? UNKNOWN_MATERIAL_LABEL)
    : null;
  const finishes = finishLabels(
    options.finishCodes
      .filter((code) => !names?.finishes.get(code)?.required)
      .map((code) => names?.finishes.get(code)?.name),
  );
  return [material, ...finishes, precisionLabel(options.layerHeightMm)].filter(
    (part) => part !== null,
  );
}

/**
 * 최소 주문 금액 (부가세 포함 합계 기준, 4차 QA 7번 · S15P31D110-393).
 * 응답에는 부족 금액만 있어 부가세 포함 합계에 더한다
 */
export function minimumOrderAmount(
  summary: Pick<QuoteSheet['summary'], 'totalWithVat' | 'shortfallKrw'>,
) {
  return summary.totalWithVat + summary.shortfallKrw;
}

/** 만료됐는지. 서버는 기한이 지난 QUOTED를 EXPIRED로 주지만, 화면을 연 채 기한이 지난 경우는 expired로 받는다 */
export function isExpired(quote: QuoteSheet, expired = false) {
  return quote.status === 'EXPIRED' || (quote.status === 'QUOTED' && expired);
}

/** 만료 안내. 같은 파일로 새 견적을 만드는 기능은 아직 없어 새로 올리게 한다 */
export const EXPIRED_NOTICE =
  '주문 기한이 지난 견적이에요. 새 견적을 받아주세요.';

/** 주문하기를 누를 수 없는 이유. 누를 수 있으면 null */
export function orderBlockedReason(
  quote: QuoteSheet,
  expired = false,
): string | null {
  if (quote.status === 'ACCEPTED') return '이미 주문한 견적이에요.';
  if (isExpired(quote, expired)) return EXPIRED_NOTICE;
  if (quote.status !== 'QUOTED') return '지금은 주문할 수 없는 견적이에요.';
  if (quote.summary.partial) {
    return '금액이 정해지지 않은 품목이 있어 아직 주문할 수 없어요.';
  }
  if (!quote.summary.minimumOrderMet) {
    return `최소 주문 금액까지 ${formatMoney(quote.summary.shortfallKrw)}이 모자라요. 조건 바꾸기로 수량을 늘리면 주문할 수 있어요.`;
  }
  return null;
}
