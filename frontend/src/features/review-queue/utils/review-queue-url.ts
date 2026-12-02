import type { ReviewTaskQuery, ReviewTaskStatus } from '../types';

export const REVIEW_PAGE_SIZE = 20;
export const REVIEW_STATUSES = [
  'OPEN',
  'APPROVED',
  'ADJUSTED',
  'REJECTED',
] as const satisfies readonly ReviewTaskStatus[];

export const REVIEW_REASONS = {
  DFM_FAIL: 'DFM 확인 필요',
  QUANTITY_LIMIT: '수량 상한 초과',
  RAG_BOUNDARY: '유사 이력 경계값',
  HIGH_AMOUNT: '고액 견적',
  DUE_DATE_TOO_SHORT: '희망 납기 부족',
  KEYWORD: '요청 내용 확인',
  PROHIBITED_KEYWORD: '금지 키워드',
  AI_UNRESOLVED: 'AI 해석 미확정',
  UNKNOWN_MATERIAL_OR_FINISH: '재질·후공정 확인',
  ANALYSIS_FAILED: '형상 분석 실패',
  COMPLEX_MODEL: '복잡한 모델(측정 상한)',
  RAG_UNAVAILABLE: '유사 이력 조회 실패',
  MIN_WALL_UNCERTAIN: '벽 두께 판정 불확실',
  MANUAL_PRICE_CHANGE: '수동 단가 옵션 변경',
} as const;

export function reviewReasonLabel(code: string): string {
  return Object.hasOwn(REVIEW_REASONS, code)
    ? REVIEW_REASONS[code as keyof typeof REVIEW_REASONS]
    : code;
}

export function parseReviewQuery(
  params: Pick<URLSearchParams, 'get'>,
): ReviewTaskQuery {
  const rawPage = params.get('page') ?? '';
  const reason = params.get('reason') ?? '';
  return {
    status:
      REVIEW_STATUSES.find((value) => value === params.get('status')) ?? 'OPEN',
    page: /^\d{1,6}$/.test(rawPage) ? Math.max(1, Number(rawPage)) : 1,
    size: REVIEW_PAGE_SIZE,
    ...(/^[A-Z_]{1,40}$/.test(reason) ? { reason } : {}),
  };
}

export function selectedReviewTask(params: Pick<URLSearchParams, 'get'>) {
  const value = params.get('taskId') ?? '';
  return /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
}

/** 조건·페이지 변경 때 taskId를 생략해 이전 상세 선택을 해제한다. */
export function reviewQueueHref(query: ReviewTaskQuery, taskId?: string) {
  const params = new URLSearchParams();
  if (query.status !== 'OPEN') params.set('status', query.status);
  if (query.reason) params.set('reason', query.reason);
  if (query.page > 1) params.set('page', String(query.page));
  if (taskId) params.set('taskId', taskId);
  const search = params.toString();
  const suffix = search ? `?${search}` : '';
  return `/backoffice/ops/reviews${suffix}`;
}
