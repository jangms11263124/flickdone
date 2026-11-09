/** 운영에서 누적 제한만 해제한다. 요청 빈도·동시 실행·시간 제한과는 별개다. */
export const MODEL_CALL_LIMIT_MODES = ['cumulative', 'unlimited'] as const;
export type ModelCallLimitMode = (typeof MODEL_CALL_LIMIT_MODES)[number];

export function modelCallLimitReached(
  calls: number,
  maxCalls: number,
  mode: ModelCallLimitMode = 'cumulative',
): boolean {
  return mode !== 'unlimited' && calls >= maxCalls;
}
