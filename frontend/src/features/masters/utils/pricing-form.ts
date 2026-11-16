import type { MachineProfile, PricingSetting } from '../api/masters-api';
import {
  POLICY_LIMITS,
  numberError,
  percentText,
  ratioFromPercent,
  type NumberRule,
} from './number-input';

/** 수량 할인 구간 한 줄. 할인율은 퍼센트 글자로 들고 있다가 저장할 때 서버 비율(rate)로 바꾼다 */
export type DiscountRow = { minQty: string; discountPercent: string };

/** 입력 칸 값은 모두 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type PricingForm = {
  /** 원가에 더하는 마진. 서버 값은 비율(0.35)이고 화면은 퍼센트(35) */
  marginPercent: string;
  minimumOrderKrw: string;
  roundingUnitKrw: string;
  discounts: DiscountRow[];
  quoteValidityDays: string;
  standardLeadTimeBusinessDays: string;
  /** 부가세율. 서버 값은 비율(0.1)이고 화면은 퍼센트(10) */
  vatPercent: string;
  nestingGapMm: string;
  defaultMachineCode: string;
};

export type PricingField = keyof PricingForm;
export type PricingErrors = Partial<Record<PricingField, string>>;

export const PRICING_FIELD_LABEL: Record<PricingField, string> = {
  marginPercent: '마진율',
  minimumOrderKrw: '최소 주문 금액',
  roundingUnitKrw: '금액 반올림 단위',
  discounts: '수량 할인',
  quoteValidityDays: '견적 유효기간',
  standardLeadTimeBusinessDays: '기본 납기',
  vatPercent: '부가세율',
  nestingGapMm: '동시 적재 간격',
  defaultMachineCode: '기본 장비',
};

/**
 * 입력 범위. 서버(backend/src/policy/policy.schema.ts)가 정하는 것은 하한과 비율 상한(마진율 1000%, 부가세율·할인율 100%)이고,
 * 날짜·간격의 상한(365일, 100mm)은 엉뚱한 큰 값이 견적 계산(유효기간 날짜·영업일 계산)을 깨뜨리지 않게 화면에서 거는 한도다.
 * 수량 할인의 최소 수량 상한(10,000)은 품목 수량 범위에 맞춘 화면 한도다.
 */
export const PRICING_LIMITS = {
  marginPercent: 1000,
  vatPercent: 100,
  discountPercent: 100,
  days: 365,
  nestingGapMm: 100,
  /** 견적 품목 하나의 수량은 1~10,000개(backend/src/pricing/pricing-engine.ts)라 이보다 큰 구간은 적용될 수 없다 */
  itemQuantity: 10_000,
  percentDigits: 4,
} as const;

const MINIMUM_ORDER_KRW: NumberRule = {
  integer: true,
  max: POLICY_LIMITS.minimumOrderKrw,
};
const ROUNDING_UNIT_KRW: NumberRule = {
  integer: true,
  moreThan: 0,
  max: POLICY_LIMITS.roundingUnitKrw,
};
const PERCENT = (max: number): NumberRule => ({
  max,
  digits: PRICING_LIMITS.percentDigits,
});
const DAYS: NumberRule = {
  integer: true,
  moreThan: 0,
  max: PRICING_LIMITS.days,
};

export function pricingToForm(setting: PricingSetting): PricingForm {
  return {
    marginPercent: percentText(setting.margin_rate),
    minimumOrderKrw: String(setting.minimum_order_krw),
    roundingUnitKrw: String(setting.rounding_unit_krw),
    discounts: [...setting.quantity_discounts]
      .sort((a, b) => a.min_qty - b.min_qty)
      .map((row) => ({
        minQty: String(row.min_qty),
        discountPercent: percentText(1 - row.rate),
      })),
    quoteValidityDays: String(setting.quote_validity_days),
    standardLeadTimeBusinessDays: String(
      setting.standard_lead_time_business_days,
    ),
    vatPercent: percentText(setting.vat_rate),
    nestingGapMm: String(setting.nesting_gap_mm),
    defaultMachineCode: setting.default_machine_code,
  };
}

type Context = {
  /** 처음 불러온 값. 고치지 않은 칸은 이 값을 그대로 보낸다 */
  initial: PricingSetting;
  machines: readonly MachineProfile[];
};

export type PricingResult =
  { ok: true; value: PricingSetting } | { ok: false; errors: PricingErrors };

/**
 * 입력을 서버 형식으로 바꾼다. 설정은 값 전체를 교체하므로 고치지 않은 칸은 처음 값을 그대로 담는다
 * (퍼센트 변환에서 생기는 반올림이 모르는 사이에 값을 바꾸지 않게).
 */
export function validatePricingForm(
  form: PricingForm,
  { initial, machines }: Context,
): PricingResult {
  const start = pricingToForm(initial);
  const errors: PricingErrors = {};

  // 고치지 않은 칸은 검사하지 않고 처음 값을 쓴다. 고친 칸만 규칙대로 검사해 숫자로 바꾼다
  const read = (
    field: Exclude<PricingField, 'discounts' | 'defaultMachineCode'>,
    original: number,
    rule: NumberRule,
    convert: (value: number) => number = (value) => value,
  ): number => {
    const text = form[field].trim();
    if (text === start[field]) return original;
    const parsed = numberError(text, rule);
    if (typeof parsed === 'string') {
      errors[field] = parsed;
      return 0;
    }
    return convert(parsed);
  };

  const marginRate = read(
    'marginPercent',
    initial.margin_rate,
    PERCENT(PRICING_LIMITS.marginPercent),
    ratioFromPercent,
  );
  const minimumOrderKrw = read(
    'minimumOrderKrw',
    initial.minimum_order_krw,
    MINIMUM_ORDER_KRW,
  );
  const roundingUnitKrw = read(
    'roundingUnitKrw',
    initial.rounding_unit_krw,
    ROUNDING_UNIT_KRW,
  );
  const quoteValidityDays = read(
    'quoteValidityDays',
    initial.quote_validity_days,
    DAYS,
  );
  const standardLeadTime = read(
    'standardLeadTimeBusinessDays',
    initial.standard_lead_time_business_days,
    DAYS,
  );
  const vatRate = read(
    'vatPercent',
    initial.vat_rate,
    PERCENT(PRICING_LIMITS.vatPercent),
    ratioFromPercent,
  );
  const nestingGap = read('nestingGapMm', initial.nesting_gap_mm, {
    max: PRICING_LIMITS.nestingGapMm,
    digits: 2,
  });

  const discounts = readDiscounts(form.discounts, initial, errors);

  const machine = machines.find((m) => m.code === form.defaultMachineCode);
  if (!form.defaultMachineCode) {
    errors.defaultMachineCode = '기본 장비를 골라주세요.';
  } else if (!machine?.active) {
    errors.defaultMachineCode = '사용 중인 장비만 기본 장비로 고를 수 있어요.';
  } else if (!machine.layerHeightsMm.includes(machine.defaultLayerHeightMm)) {
    errors.defaultMachineCode = `‘${machine.name}’ 장비의 기본 레이어 두께가 고를 수 있는 두께에 없어요. 장비 설정을 먼저 확인해주세요.`;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      margin_rate: marginRate,
      minimum_order_krw: minimumOrderKrw,
      rounding_unit_krw: roundingUnitKrw,
      quantity_discounts: discounts,
      quote_validity_days: quoteValidityDays,
      standard_lead_time_business_days: standardLeadTime,
      vat_rate: vatRate,
      nesting_gap_mm: nestingGap,
      default_machine_code: form.defaultMachineCode,
    },
  };
}

function readDiscounts(
  rows: readonly DiscountRow[],
  initial: PricingSetting,
  errors: PricingErrors,
): PricingSetting['quantity_discounts'] {
  // 처음 값과 같은 줄(구간·할인율 글자가 같음)은 원래 비율을 그대로 쓴다
  const original = new Map(
    initial.quantity_discounts.map((row) => [
      `${row.min_qty}|${percentText(1 - row.rate)}`,
      row.rate,
    ]),
  );
  const result: PricingSetting['quantity_discounts'] = [];
  const seen = new Set<number>();
  for (const [index, row] of rows.entries()) {
    const label = `${index + 1}번째 구간`;
    const minQty = numberError(row.minQty, {
      prefix: `${label} 최소 수량`,
      integer: true,
      moreThan: 0,
      max: PRICING_LIMITS.itemQuantity,
    });
    const percent = numberError(row.discountPercent, {
      prefix: `${label} 할인율`,
      ...PERCENT(PRICING_LIMITS.discountPercent),
    });
    if (typeof minQty === 'string') {
      errors.discounts ??= minQty;
      continue;
    }
    if (typeof percent === 'string') {
      errors.discounts ??= percent;
      continue;
    }
    if (seen.has(minQty)) {
      errors.discounts ??= `최소 수량 ${minQty}개 구간이 두 번 있어요. 같은 수량은 한 번만 쓸 수 있어요.`;
      continue;
    }
    seen.add(minQty);
    result.push({
      min_qty: minQty,
      // rate는 가격에 곱하는 비율이다(1이면 할인 없음, 0.95면 5% 할인)
      rate:
        original.get(`${minQty}|${row.discountPercent.trim()}`) ??
        ratioFromPercent(100 - percent),
    });
  }
  return result.sort((a, b) => a.min_qty - b.min_qty);
}

/** 입력 중인 폼에서 처음 값과 달라진 칸. 앞뒤 공백만 다른 것은 바뀐 것이 아니다 */
export function changedPricingFormFields(
  form: PricingForm,
  initial: PricingForm,
): PricingField[] {
  const changed: PricingField[] = [];
  for (const field of Object.keys(PRICING_FIELD_LABEL) as PricingField[]) {
    if (field === 'discounts') {
      if (discountKey(form.discounts) !== discountKey(initial.discounts)) {
        changed.push(field);
      }
    } else if (form[field].trim() !== initial[field].trim()) {
      changed.push(field);
    }
  }
  return changed;
}

const discountKey = (rows: readonly DiscountRow[]) =>
  JSON.stringify(
    rows.map((row) => [row.minQty.trim(), row.discountPercent.trim()]),
  );

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const PRICING_SERVER_FIELDS = {
  margin_rate: 'marginPercent',
  minimum_order_krw: 'minimumOrderKrw',
  rounding_unit_krw: 'roundingUnitKrw',
  quantity_discounts: 'discounts',
  quote_validity_days: 'quoteValidityDays',
  standard_lead_time_business_days: 'standardLeadTimeBusinessDays',
  vat_rate: 'vatPercent',
  nesting_gap_mm: 'nestingGapMm',
  default_machine_code: 'defaultMachineCode',
} as const satisfies Record<string, PricingField>;
