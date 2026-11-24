import { dfmMeasureText } from '@/features/quotes/utils/quote-sheet';
import type { ReviewTaskDetail } from '../types';

type Item = ReviewTaskDetail['items'][number];

/** 명세에 없는 코드가 와도 화면이 깨지지 않게 코드 그대로 보인다. 'constructor' 같은 기본 속성 이름은 찾지 않는다. */
function labelOf(map: Record<string, string>, code: string): string {
  return Object.hasOwn(map, code) ? map[code] : code;
}

// DFM 규칙 이름은 운영자 용어(quote-sheet.ts operatorDfmRuleName), 측정값 문구는 05 견적서와 같은 dfmMeasureText를 쓴다

const AI_CALL_KINDS: Record<string, string> = {
  NL3D_INTERPRET: '자연어 3D 해석',
  INTERPRET: '요청 해석',
  SPEC_READ: '사양서 판독',
  DFM_EXPLAIN: 'DFM 설명',
  EMBED: '임베딩',
};
export const aiCallKindLabel = (code: string) => labelOf(AI_CALL_KINDS, code);

const ANALYSIS_STATUSES: Record<string, string> = {
  QUEUED: '분석 대기',
  RUNNING: '분석 중',
  SUCCEEDED: '분석 완료',
  FAILED: '분석 실패',
};
export const analysisStatusLabel = (code: string) =>
  labelOf(ANALYSIS_STATUSES, code);
/** 분석 상태 배지 색. 실패는 위험, 완료는 성공, 그 밖(대기·진행·모르는 값)은 주의 */
export function analysisStatusTone(
  code: string,
): 'danger' | 'success' | 'warning' {
  if (code === 'FAILED') return 'danger';
  if (code === 'SUCCEEDED') return 'success';
  return 'warning';
}

const ANALYSIS_FAILURES: Record<string, string> = {
  PARSE_ERROR: '파일을 해석하지 못함',
  WORKER_ERROR: '분석 작업 오류',
  QUEUE_TIMEOUT: '분석 대기 시간 초과',
};
export const analysisFailureLabel = (code: string) =>
  labelOf(ANALYSIS_FAILURES, code);

const FILE_STATUSES: Record<string, string> = {
  UPLOADING: '업로드 중',
  UPLOADED: '업로드 완료',
  INVALID: '사용할 수 없는 파일',
};
export const fileStatusLabel = (code: string) => labelOf(FILE_STATUSES, code);

const ORIENTATIONS: Record<string, string> = {
  ORIGINAL: '원본 방향',
  X_UP: 'X축 세움',
  Y_UP: 'Y축 세움',
};
export const orientationLabel = (code: string) => labelOf(ORIENTATIONS, code);

const PRICING_SOURCES: Record<string, string> = {
  ENGINE: '엔진 계산',
  MANUAL: '운영자 수동 단가',
};
export const pricingSourceLabel = (code: string) =>
  labelOf(PRICING_SOURCES, code);

const REVISION_AUTHORS: Record<string, string> = {
  CUSTOMER: '고객 요청',
  OPERATOR: '운영자 조정',
};
export const revisionAuthorLabel = (code: string) =>
  labelOf(REVISION_AUTHORS, code);

/** 마진율 0.35 → '35%'. 소수점 둘째 자리까지 보이되 끝의 0은 지운다. */
export function formatPercent(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

/** 수량 할인·RAG 계수처럼 곱하는 값: 1.2048 → '×1.2048' */
export function formatFactor(value: number): string {
  return `×${Number(value.toFixed(4))}`;
}

/** 0~1 유사도: 0.8731 → '0.8731' */
export function formatRatio(value: number): string {
  return String(Number(value.toFixed(4)));
}

/**
 * 승인할 수 없게 막는 품목 조건 (docs/api.md 6장).
 * 가격 없는 품목은 조정으로 가격을 정해야 하고, 파일이 삭제됐거나 INVALID이면 승인·조정 모두 할 수 없다.
 */
export type ReviewItemBlock = 'NO_PRICE' | 'FILE_DELETED' | 'FILE_INVALID';

export function itemBlocks(item: Item): ReviewItemBlock[] {
  const blocks: ReviewItemBlock[] = [];
  if (item.price === null) blocks.push('NO_PRICE');
  if (item.file.deleted) blocks.push('FILE_DELETED');
  else if (item.file.status === 'INVALID') blocks.push('FILE_INVALID');
  return blocks;
}

export type ReviewActionAvailability = {
  /** 열린 검토 건이 아니면 처리할 수 없다 */
  open: boolean;
  /**
   * 사유에 금지 키워드(PROHIBITED_KEYWORD)가 있다. 다른 사유와 섞여도 반려만 할 수 있다.
   * 서버가 승인·조정을 409 PROHIBITED_KEYWORD_REJECT_ONLY로 막는다 (docs/api.md 6장, 결정 A2)
   */
  prohibitedKeyword: boolean;
  /** 가격이 없는 품목 번호. 있으면 승인할 수 없고 조정으로 가격을 정해야 한다 */
  noPriceItemNos: number[];
  /** 원본이 삭제됐거나 INVALID인 품목 번호. 있으면 승인·조정 모두 할 수 없고 반려만 가능하다 */
  unusableFileItemNos: number[];
  canApprove: boolean;
  canAdjust: boolean;
  canReject: boolean;
};

export function reviewActionAvailability(
  task: Pick<ReviewTaskDetail, 'status' | 'items' | 'reasons'>,
): ReviewActionAvailability {
  const open = task.status === 'OPEN';
  const prohibitedKeyword = task.reasons.some(
    (reason) => reason.code === 'PROHIBITED_KEYWORD',
  );
  const noPriceItemNos: number[] = [];
  const unusableFileItemNos: number[] = [];
  for (const item of task.items) {
    const blocks = itemBlocks(item);
    if (blocks.includes('NO_PRICE')) noPriceItemNos.push(item.itemNo);
    if (blocks.includes('FILE_DELETED') || blocks.includes('FILE_INVALID'))
      unusableFileItemNos.push(item.itemNo);
  }
  const filesUsable = unusableFileItemNos.length === 0;
  return {
    open,
    prohibitedKeyword,
    noPriceItemNos,
    unusableFileItemNos,
    canApprove:
      open && !prohibitedKeyword && filesUsable && noPriceItemNos.length === 0,
    canAdjust: open && !prohibitedKeyword && filesUsable,
    canReject: open,
  };
}

// 0.1mm 아래 값이 많아 DFM 측정값(소수 둘째 자리)보다 한 자리 더 보인다
const EXCLUDED_MM = new Intl.NumberFormat('ko-KR', {
  maximumFractionDigits: 3,
});
/**
 * 벽 두께 측정에서 뺀 짧은 거리(마주 보지 않는 면까지). 판정에 쓰지 않은 근거라 '측정'과 나눠 적는다 (S15P31D110-427)
 */
export const excludedWallText = (mm: number) =>
  `제외 관측 ${EXCLUDED_MM.format(mm)} mm`;

type Check = Item['dfm']['checks'][number];

/**
 * 운영자 DFM 카드의 측정 · 기준 문구. 밀폐 공동은 있다(1) · 없다(0)로 재서 숫자로 적으면 '측정 0 · 기준 0'이 되므로
 * 말로 바꾼다 (S15P31D110-435). 나머지는 05 견적서와 같은 dfmMeasureText
 */
export function operatorMeasureText(
  check: Pick<Check, 'ruleCode' | 'measured' | 'threshold'>,
): string | null {
  if (check.ruleCode !== 'ENCLOSED_CAVITY') return dfmMeasureText(check);
  if (check.measured === null) return null;
  return check.measured > 0 ? '배출구 없는 내부 공간 있음' : '내부 공간 없음';
}

const CROSSING: Record<string, string> = {
  FOUND: '교차 면 있음',
  NONE: '교차 면 없음',
  NOT_CHECKED: '교차 면 확인 못 함',
};

/**
 * MESH_ERROR 세부 개수 (docs/ai/422, S15P31D110-435). 저장 전 분석이면 null.
 * 교차 면은 첫 한 쌍에서 검사를 멈춰 개수가 없다. 카드는 FAIL일 때만 부른다(개수는 판정한 메시 기준이라
 * 수리에 성공하면 고친 메시를 세어 거의 0이다). 모두 0이고 교차도 없으면 면 방향 · 찌그러진 면처럼
 * 개수로 잡히지 않는 문제라 '문제 없음'으로 읽히지 않게 한 줄로 적는다 (!436 리뷰 P4)
 */
export function meshErrorLines(
  errors: Item['meshErrors'],
): { label: string; value: string }[] | null {
  if (!errors) return null;
  const uncounted =
    errors.holeCount === 0 &&
    errors.boundaryEdgeCount === 0 &&
    errors.nonManifoldEdgeCount === 0 &&
    errors.nonManifoldVertexCount === 0 &&
    errors.selfIntersection !== 'FOUND';
  if (uncounted)
    return [
      {
        label: '형상 문제',
        value:
          '개수로 잡히지 않는 문제 (면 방향 · 찌그러진 면 · 겹친 면 · 부피 등)',
      },
    ];
  return [
    {
      label: '열린 구멍',
      value: `${errors.holeCount}개 (열린 모서리 ${errors.boundaryEdgeCount}개)`,
    },
    {
      label: '잘못 이어진 면',
      value: `모서리 ${errors.nonManifoldEdgeCount}개 · 꼭짓점 ${errors.nonManifoldVertexCount}개`,
    },
    {
      label: '서로 교차하는 면',
      value: labelOf(CROSSING, errors.selfIntersection),
    },
  ];
}
