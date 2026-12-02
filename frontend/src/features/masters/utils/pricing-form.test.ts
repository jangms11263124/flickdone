import { describe, expect, it } from 'vitest';
import { samplePolicy } from '../test/sample-policy';
import {
  changedPricingFormFields,
  pricingToForm,
  validatePricingForm,
  type PricingForm,
} from './pricing-form';

const initial = samplePolicy.settings.PRICING;
const machines = samplePolicy.machineProfiles;
const context = { initial, machines };

/** 서버가 마진 0.35·부가세 0.1·구간 2개를 가진 정책을 준 경우 */
const rich = {
  ...initial,
  margin_rate: 0.35,
  quantity_discounts: [
    { min_qty: 10, rate: 0.95 },
    { min_qty: 30, rate: 0.9 },
  ],
};

function errorsOf(
  form: PricingForm,
  ctx: Parameters<typeof validatePricingForm>[1] = context,
) {
  const result = validatePricingForm(form, ctx);
  if (result.ok) throw new Error('오류가 있어야 한다');
  return result.errors;
}

describe('단가 정책 폼 변환', () => {
  it('서버 비율을 퍼센트 글자로 보인다 (부동소수 오차 없이)', () => {
    const form = pricingToForm(rich);
    expect(form.marginPercent).toBe('35');
    expect(form.vatPercent).toBe('10');
    // 1 - 0.95 = 0.050000000000000044 이지만 5로 보인다
    expect(form.discounts).toEqual([
      { minQty: '10', discountPercent: '5' },
      { minQty: '30', discountPercent: '10' },
    ]);
  });

  it('고치지 않은 폼은 처음 값을 그대로 돌려준다', () => {
    const result = validatePricingForm(pricingToForm(rich), {
      initial: rich,
      machines,
    });
    expect(result).toEqual({ ok: true, value: rich });
  });

  it('처음 값이 소수 4자리를 넘어도 고치지 않은 칸은 원래 값을 보낸다', () => {
    const precise = {
      ...rich,
      margin_rate: 0.1234567, // 퍼센트로는 12.34567이라 화면(소수 4자리)에서 반올림된다
      quantity_discounts: [{ min_qty: 5, rate: 0.9544567 }],
    };
    const form = { ...pricingToForm(precise), nestingGapMm: '4' };
    expect(form.marginPercent).toBe('12.3457');
    const result = validatePricingForm(form, { initial: precise, machines });
    expect(result).toMatchObject({
      ok: true,
      value: {
        margin_rate: 0.1234567,
        nesting_gap_mm: 4,
        quantity_discounts: [{ min_qty: 5, rate: 0.9544567 }],
      },
    });
  });
});

describe('단가 정책 입력 검증', () => {
  const form = pricingToForm(rich);
  const ctx = { initial: rich, machines };

  it('퍼센트를 서버 비율로 바꾼다', () => {
    const result = validatePricingForm(
      {
        ...form,
        marginPercent: '40.5',
        vatPercent: '8',
        discounts: [
          { minQty: '50', discountPercent: '15' },
          { minQty: '10', discountPercent: '2.5' },
        ],
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        margin_rate: 0.405,
        vat_rate: 0.08,
        // 할인율 15% → 가격에 곱하는 비율 0.85, 구간은 수량순으로 정렬
        quantity_discounts: [
          { min_qty: 10, rate: 0.975 },
          { min_qty: 50, rate: 0.85 },
        ],
      },
    });
  });

  it('금액 · 일수 · 간격의 형식과 범위를 검사한다', () => {
    const errors = errorsOf(
      {
        ...form,
        minimumOrderKrw: '1.5',
        roundingUnitKrw: '0',
        quoteValidityDays: '366',
        standardLeadTimeBusinessDays: '0',
        nestingGapMm: '-1',
      },
      ctx,
    );
    expect(errors.minimumOrderKrw).toContain('정수');
    expect(errors.roundingUnitKrw).toContain('0보다 큰');
    expect(errors.quoteValidityDays).toBe('365 이하로 입력해주세요.');
    expect(errors.standardLeadTimeBusinessDays).toContain('0보다 큰');
    expect(errors.nestingGapMm).toContain('숫자');
    expect(errorsOf({ ...form, nestingGapMm: '101' }, ctx).nestingGapMm).toBe(
      '100 이하로 입력해주세요.',
    );
    expect(errorsOf({ ...form, nestingGapMm: '1.234' }, ctx).nestingGapMm).toBe(
      '소수 2자리까지 입력할 수 있어요.',
    );
  });

  it('최소 주문 금액은 10,000,000원, 반올림 단위는 10,000원까지만 받는다', () => {
    const errors = errorsOf(
      { ...form, minimumOrderKrw: '10000001', roundingUnitKrw: '10001' },
      ctx,
    );
    expect(errors.minimumOrderKrw).toBe('10,000,000 이하로 입력해주세요.');
    expect(errors.roundingUnitKrw).toBe('10,000 이하로 입력해주세요.');
    expect(
      validatePricingForm(
        { ...form, minimumOrderKrw: '10000000', roundingUnitKrw: '10000' },
        ctx,
      ).ok,
    ).toBe(true);
  });

  it('마진율은 1000%, 부가세율 · 할인율은 100%까지만 받는다', () => {
    const errors = errorsOf(
      {
        ...form,
        marginPercent: '1000.5',
        vatPercent: '101',
        discounts: [{ minQty: '10', discountPercent: '100.5' }],
      },
      ctx,
    );
    expect(errors.marginPercent).toBe('1,000 이하로 입력해주세요.');
    expect(errors.vatPercent).toBe('100 이하로 입력해주세요.');
    expect(errors.discounts).toContain('1번째 구간 할인율');
    expect(
      validatePricingForm({ ...form, marginPercent: '1000' }, ctx).ok,
    ).toBe(true);
  });

  it('수량 할인은 구간 입력 오류와 같은 수량 중복을 알려 준다', () => {
    expect(
      errorsOf(
        { ...form, discounts: [{ minQty: '', discountPercent: '5' }] },
        ctx,
      ).discounts,
    ).toContain('1번째 구간 최소 수량');
    expect(
      errorsOf(
        {
          ...form,
          discounts: [
            { minQty: '10', discountPercent: '5' },
            { minQty: '10', discountPercent: '8' },
          ],
        },
        ctx,
      ).discounts,
    ).toContain('두 번');
    // 구간이 없는 것은 할인하지 않는다는 뜻이라 허용
    expect(validatePricingForm({ ...form, discounts: [] }, ctx).ok).toBe(true);
  });

  it('할인 구간의 최소 수량은 품목 수량 상한(10,000)까지만 받는다', () => {
    const rows = (minQty: string) => [{ minQty, discountPercent: '5' }];
    const message = errorsOf(
      { ...form, discounts: rows('10001') },
      ctx,
    ).discounts;
    expect(message).toContain('1번째 구간 최소 수량');
    expect(message).toContain('10,000 이하로 입력해주세요.');
    expect(
      validatePricingForm({ ...form, discounts: rows('10000') }, ctx).ok,
    ).toBe(true);
  });

  it('기본 장비는 사용 중이고 기본 레이어 두께가 유효한 장비만 받는다', () => {
    expect(
      errorsOf({ ...form, defaultMachineCode: '' }, ctx).defaultMachineCode,
    ).toContain('골라주세요');
    const inactive = machines.map((m) => ({ ...m, active: false }));
    expect(
      errorsOf(form, { initial: rich, machines: inactive }).defaultMachineCode,
    ).toContain('사용 중인 장비');
    const broken = machines.map((m) => ({
      ...m,
      defaultLayerHeightMm: 0.2,
    }));
    expect(
      errorsOf(form, { initial: rich, machines: broken }).defaultMachineCode,
    ).toContain('기본 레이어 두께');
  });
});

describe('단가 정책 변경 내용', () => {
  it('처음 값과 달라진 칸만 알려 주고 공백만 다른 것은 바뀐 것이 아니다', () => {
    const start = pricingToForm(rich);
    expect(changedPricingFormFields(start, start)).toEqual([]);
    expect(
      changedPricingFormFields(
        {
          ...start,
          marginPercent: ' 35 ',
          vatPercent: '8',
          discounts: [{ minQty: '10', discountPercent: '6' }],
        },
        start,
      ),
    ).toEqual(['discounts', 'vatPercent']);
  });
});
