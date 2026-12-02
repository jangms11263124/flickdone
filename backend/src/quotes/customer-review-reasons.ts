import type { PolicySnapshot } from '../policy/policy.schema';
import type { QuoteCalculation } from './quote-calculation';
import type { CustomerReviewReason } from './quote.schema';

/** 내부 코드 그대로 고객에게 보내는 사유 */
const SAME_CODES = [
  'MIN_WALL_UNCERTAIN',
  'ANALYSIS_FAILED',
  'COMPLEX_MODEL',
  'QUANTITY_LIMIT',
  'DUE_DATE_TOO_SHORT',
  'MANUAL_PRICE_CHANGE',
] as const satisfies readonly CustomerReviewReason['code'][];

/**
 * 운영자 확인 사유를 고객 화면 태그에 쓰는 모양으로 바꾼다 (미리보기 응답 · 409 REVIEW_CONFIRMATION_REQUIRED 공통).
 * - DFM_FAIL은 제작 어려움(FAIL) 규칙마다 하나씩, 그 기준값과 함께. 규칙을 알 수 없으면 규칙 없이 하나
 * - HIGH_AMOUNT는 정책의 기준 금액(부가세 전, 이상)을 함께 보낸다
 * - 고객에게 알릴 것이 없는 내부 사유(키워드 · AI 해석 · 직접 적은 재질 등)는 견적 전체 OTHER 하나로 접는다
 * 같은 사유는 한 번만, 사유가 나온 순서대로
 */
export function customerReviewReasons(
  policy: PolicySnapshot,
  calculation: Pick<QuoteCalculation, 'items' | 'reasons'>,
): CustomerReviewReason[] {
  const responses = new Map(
    calculation.items.map((entry) => [entry.item.itemNo, entry.response]),
  );
  const reasons = new Map<string, CustomerReviewReason>();
  const add = (reason: CustomerReviewReason) => {
    const key = `${reason.code}:${reason.itemNo ?? ''}:${reason.ruleCode ?? ''}`;
    if (!reasons.has(key)) reasons.set(key, reason);
  };
  for (const { code, itemNo: rawItemNo } of calculation.reasons) {
    const itemNo = rawItemNo ?? null;
    const base = { itemNo, ruleCode: null, threshold: null, limitKrw: null };
    const same = SAME_CODES.find((known) => known === code);
    if (same) add({ ...base, code: same });
    else if (code === 'DFM_FAIL') {
      const fails =
        itemNo === null
          ? []
          : (responses.get(itemNo)?.dfm.checks ?? []).filter(
              (check) => check.verdict === 'FAIL',
            );
      if (fails.length === 0) add({ ...base, code });
      for (const check of fails)
        add({
          ...base,
          code,
          ruleCode: check.ruleCode,
          threshold: check.threshold,
        });
    } else if (code === 'HIGH_AMOUNT')
      add({
        ...base,
        code,
        limitKrw: policy.settings.REVIEW.quote_total_krw_gte,
      });
    else add({ ...base, code: 'OTHER', itemNo: null });
  }
  return [...reasons.values()];
}
