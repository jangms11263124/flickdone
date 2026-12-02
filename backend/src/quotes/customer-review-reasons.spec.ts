import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { customerReviewReasons } from './customer-review-reasons';
import type { QuoteCalculation } from './quote-calculation';

type Check = { ruleCode: string; verdict: string; threshold: number | null };

/** 사유와 품목별 검사만 있는 계산 결과 (매퍼가 읽는 것만) */
function calculation(
  reasons: QuoteCalculation['reasons'],
  checks: Record<number, Check[]> = {},
): Pick<QuoteCalculation, 'items' | 'reasons'> {
  const items = Object.entries(checks).map(([itemNo, list]) => ({
    item: { itemNo: Number(itemNo) },
    response: { dfm: { checks: list } },
  }));
  return {
    reasons,
    items: items as unknown as QuoteCalculation['items'],
  };
}

describe('customerReviewReasons', () => {
  it('제작 어려움은 FAIL 규칙마다 기준값과 함께 하나씩 보낸다', () => {
    expect(
      customerReviewReasons(
        samplePricingPolicy,
        calculation([{ code: 'DFM_FAIL', itemNo: 1 }], {
          1: [
            { ruleCode: 'MIN_WALL', verdict: 'FAIL', threshold: 0.4 },
            { ruleCode: 'MESH_ERROR', verdict: 'FAIL', threshold: null },
            { ruleCode: 'OVERHANG', verdict: 'WARN', threshold: 0.3 },
          ],
        }),
      ),
    ).toEqual([
      {
        code: 'DFM_FAIL',
        itemNo: 1,
        ruleCode: 'MIN_WALL',
        threshold: 0.4,
        limitKrw: null,
      },
      {
        code: 'DFM_FAIL',
        itemNo: 1,
        ruleCode: 'MESH_ERROR',
        threshold: null,
        limitKrw: null,
      },
    ]);
  });

  it('FAIL 규칙을 알 수 없으면 규칙 없이 하나만 보낸다', () => {
    expect(
      customerReviewReasons(
        samplePricingPolicy,
        calculation([{ code: 'DFM_FAIL', itemNo: 2 }]),
      ),
    ).toEqual([
      {
        code: 'DFM_FAIL',
        itemNo: 2,
        ruleCode: null,
        threshold: null,
        limitKrw: null,
      },
    ]);
  });

  it('고액 견적은 정책의 기준 금액을 함께 보낸다', () => {
    expect(
      customerReviewReasons(
        samplePricingPolicy,
        calculation([{ code: 'HIGH_AMOUNT' }]),
      ),
    ).toEqual([
      {
        code: 'HIGH_AMOUNT',
        itemNo: null,
        ruleCode: null,
        threshold: null,
        limitKrw: samplePricingPolicy.settings.REVIEW.quote_total_krw_gte,
      },
    ]);
  });

  it('알릴 것이 없는 내부 사유는 견적 전체 OTHER 하나로 접고, 같은 사유는 한 번만 보낸다', () => {
    const reasons = customerReviewReasons(
      samplePricingPolicy,
      calculation([
        { code: 'PROHIBITED_KEYWORD' },
        { code: 'KEYWORD' },
        { code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: 1 },
        { code: 'MIN_WALL_UNCERTAIN', itemNo: 1 },
        { code: 'ANALYSIS_FAILED', itemNo: 1 },
        { code: 'ANALYSIS_FAILED', itemNo: 1 },
        { code: 'COMPLEX_MODEL', itemNo: 2 },
        { code: 'QUANTITY_LIMIT', itemNo: 2 },
        { code: 'DUE_DATE_TOO_SHORT' },
        { code: 'MANUAL_PRICE_CHANGE' },
      ]),
    );
    expect(reasons.map((r) => `${r.code}:${r.itemNo ?? ''}`)).toEqual([
      'OTHER:',
      'MIN_WALL_UNCERTAIN:1',
      'ANALYSIS_FAILED:1',
      'COMPLEX_MODEL:2',
      'QUANTITY_LIMIT:2',
      'DUE_DATE_TOO_SHORT:',
      'MANUAL_PRICE_CHANGE:',
    ]);
    // 금지 키워드 같은 내부 코드 이름은 내보내지 않는다
    expect(JSON.stringify(reasons)).not.toContain('KEYWORD');
  });
});
