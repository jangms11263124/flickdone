import type { QuoteEstimate } from '../api/quotes-api';

/** 서버가 보낸 운영자 확인 사유 하나 (미리보기 reviewReasons · 409 REVIEW_CONFIRMATION_REQUIRED details.reviewReasons) */
export type ReviewReason = QuoteEstimate['reviewReasons'][number];

/** 서버가 사유를 보내지 않았거나 화면이 모르는 사유일 때 (태그가 하나도 없지 않게) */
export const REVIEW_FALLBACK_TAG = '운영자가 확인할 내용이 있어요';

/** 운영자가 단가를 정한 견적의 조건을 바꿀 때. 경고 태그가 아니라 안내 문장으로 둔다 (2026-11-19 사용자 결정) */
export const MANUAL_PRICE_NOTICE =
  '운영자가 정한 금액이 있어 바꾼 조건으로 금액을 다시 정해요.';

/**
 * 제작 어려움(FAIL) 규칙을 고객이 바로 알아듣는 문장으로. 최소 벽 두께는 기준값을 넣어 따로 만든다.
 * 가는 돌출부 · 기울어진 면 · 막힌 공간은 지금 판정상 FAIL이 나지 않지만 규칙이 바뀌면 쓰도록 남긴다 (2026-11-19)
 */
const FAIL_TAGS: Record<string, string> = {
  BUILD_VOLUME: '출력하기엔 너무 커요',
  MESH_ERROR: '면이 겹치거나 끊긴 곳이 있어요',
  MIN_FEATURE: '너무 가는 부분이 있어요',
  OVERHANG: '아래로 기울어진 면이 많아요',
  ENCLOSED_CAVITY: '속이 막힌 빈 공간이 있어요',
};

const mm = (value: number) => `${Number(value.toFixed(2))}mm`;

/** 3,000,000 → '300만 원', 만 원 단위가 아니면 '3,000,500원' */
export function wonLabel(krw: number) {
  return krw % 10_000 === 0
    ? `${(krw / 10_000).toLocaleString('ko-KR')}만 원`
    : `${krw.toLocaleString('ko-KR')}원`;
}

/** 사유 하나의 태그 문구. 안내로 보이는 수동 단가는 null */
export function reviewReasonTag(reason: ReviewReason): string | null {
  switch (reason.code) {
    case 'DFM_FAIL':
      if (reason.ruleCode === 'MIN_WALL')
        return reason.threshold === null
          ? '벽이 너무 얇은 곳이 있어요'
          : `두께가 ${mm(reason.threshold)}보다 얇아요`;
      return (
        (reason.ruleCode && FAIL_TAGS[reason.ruleCode]) ??
        '제작이 어려운 부분이 있어요'
      );
    case 'MIN_WALL_UNCERTAIN':
      return '벽 두께를 정확히 재지 못했어요';
    case 'ANALYSIS_FAILED':
      return '파일을 자동으로 검사하지 못했어요';
    // 시간 · 메모리 상한으로 끝까지 재지 못함. 출력할 수 없다는 뜻이 아니다 (2026-11-19 사용자 결정)
    case 'COMPLEX_MODEL':
      return '모델이 복잡하여 운영자 검토가 필요해요';
    case 'QUANTITY_LIMIT':
      return '한 번에 만들기엔 양이 많아요';
    case 'DUE_DATE_TOO_SHORT':
      return '희망일이 예상 납기보다 빨라요';
    case 'HIGH_AMOUNT':
      return reason.limitKrw === null
        ? '금액이 커서 검토가 필요해요'
        : `부가세 전 ${wonLabel(reason.limitKrw)} 이상이라 검토가 필요해요`;
    case 'MANUAL_PRICE_CHANGE':
      return null;
    default:
      return REVIEW_FALLBACK_TAG;
  }
}

export type ReviewTagGroup = {
  /** 품목 번호. 견적 전체 사유는 null */
  itemNo: number | null;
  tags: string[];
};

export type ReviewTags = {
  /** 품목별(번호 순) · 견적 전체(맨 뒤) 태그. 같은 묶음 안에서 같은 문구는 한 번만 */
  groups: ReviewTagGroup[];
  /** 모든 태그를 한 줄로 (같은 문구는 한 번만, 품목 사유 먼저) */
  flat: string[];
  /** 운영자가 정한 금액을 다시 정한다는 안내를 보인다 */
  manualPrice: boolean;
};

/**
 * 운영자 확인 사유를 태그로 묶는다 (02 아래 바 · 확인 창 · 05-2 안내 상자 공통).
 * 사유를 받지 못했거나(null) 태그로 보일 사유가 없으면, 수동 단가 안내가 없는 한 '운영자가 확인할 내용이 있어요' 하나를 둔다
 */
export function reviewTags(
  reasons: readonly ReviewReason[] | null | undefined,
): ReviewTags {
  const byItem = new Map<number | null, Set<string>>();
  let manualPrice = false;
  for (const reason of reasons ?? []) {
    if (reason.code === 'MANUAL_PRICE_CHANGE') manualPrice = true;
    const tag = reviewReasonTag(reason);
    if (tag === null) continue;
    const key = reason.itemNo;
    const set = byItem.get(key) ?? new Set<string>();
    set.add(tag);
    byItem.set(key, set);
  }
  if (byItem.size === 0 && !manualPrice)
    byItem.set(null, new Set([REVIEW_FALLBACK_TAG]));
  const groups = [...byItem.entries()]
    .map(([itemNo, tags]) => ({ itemNo, tags: [...tags] }))
    .sort(
      (a, b) =>
        (a.itemNo ?? Number.MAX_SAFE_INTEGER) -
        (b.itemNo ?? Number.MAX_SAFE_INTEGER),
    );
  const flat = [...new Set(groups.flatMap((group) => group.tags))];
  return { groups, flat, manualPrice };
}

const CODES = new Set<string>([
  'DFM_FAIL',
  'MIN_WALL_UNCERTAIN',
  'ANALYSIS_FAILED',
  'COMPLEX_MODEL',
  'QUANTITY_LIMIT',
  'DUE_DATE_TOO_SHORT',
  'HIGH_AMOUNT',
  'MANUAL_PRICE_CHANGE',
  'OTHER',
]);

const numberOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * 409 REVIEW_CONFIRMATION_REQUIRED의 details에서 사유를 꺼낸다. 오류 본문은 타입이 없어 모양을 확인하고,
 * 모르는 코드는 OTHER로 둔다. 사유 목록이 없으면 null(확인 창은 '운영자가 확인할 내용이 있어요')
 */
export function reviewReasonsFromDetails(
  details: Record<string, unknown>,
): ReviewReason[] | null {
  const raw = details.reviewReasons;
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry: unknown): ReviewReason[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const value = entry as Record<string, unknown>;
    const code =
      typeof value.code === 'string' && CODES.has(value.code)
        ? (value.code as ReviewReason['code'])
        : 'OTHER';
    const ruleCode =
      typeof value.ruleCode === 'string'
        ? (value.ruleCode as ReviewReason['ruleCode'])
        : null;
    return [
      {
        code,
        itemNo: code === 'OTHER' ? null : numberOrNull(value.itemNo),
        ruleCode,
        threshold: numberOrNull(value.threshold),
        limitKrw: numberOrNull(value.limitKrw),
      },
    ];
  });
}
