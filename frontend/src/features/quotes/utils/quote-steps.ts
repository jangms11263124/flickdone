/**
 * 견적 단계 (docs/screens.md 2장 단계 표시, 와이어프레임 v1.0).
 * 01 파일 올리기(/quote/new) · 02 제작 조건(/quotes/[quoteNo]/edit) · 03 견적 확인(05 · 06 견적서) · 04 주문 확정(05-3)
 */
export const QUOTE_STEPS = [
  { key: 'upload', label: '파일 올리기' },
  { key: 'conditions', label: '제작 조건' },
  { key: 'review', label: '견적 확인' },
  { key: 'order', label: '주문 확정' },
] as const;

export type QuoteStepKey = (typeof QUOTE_STEPS)[number]['key'];
export type QuoteStepState = 'done' | 'current' | 'upcoming';

/** 단계마다 지난 · 현재 · 남은 단계 (QUOTE_STEPS 순서) */
export function quoteStepStates(current: QuoteStepKey): QuoteStepState[] {
  const at = QUOTE_STEPS.findIndex((step) => step.key === current);
  return QUOTE_STEPS.map((_, index) => {
    if (index < at) return 'done';
    return index === at ? 'current' : 'upcoming';
  });
}

/** 휴대폰 한 줄: "제작 조건 2 / 4 · 다음: 견적 확인" (와이어프레임 02 휴대폰). 마지막 단계는 다음이 없다 */
export function quoteStepSummary(current: QuoteStepKey) {
  const at = QUOTE_STEPS.findIndex((step) => step.key === current);
  return {
    label: QUOTE_STEPS[at].label,
    position: `${at + 1} / ${QUOTE_STEPS.length}`,
    next: QUOTE_STEPS[at + 1]?.label ?? null,
  };
}
