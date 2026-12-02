import type { ReviewSetting } from '../api/masters-api';
import {
  POLICY_LIMITS,
  numberError,
  percentText,
  ratioFromPercent,
  type NumberRule,
} from './number-input';

/** 1리터 = 1,000,000mm³. 서버는 레진 탱크 용량을 mm³로 가지고 있고 화면은 리터로 입력받는다 */
const MM3_PER_LITER = 1_000_000;

/** 입력 칸 값은 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type ReviewForm = {
  /** 견적서 합계(공급가)가 이 금액 이상이면 운영자 검토 */
  quoteTotalKrw: string;
  /** 품목 하나의 수량이 이 값 이상이면 운영자 검토 */
  itemQuantity: string;
  /** 레진 탱크 용량. 서버 값은 mm³이고 화면은 리터(L) */
  resinTankLiters: string;
  /** 자연어 견적 해석이 고객에게 되묻는 최대 횟수 */
  clarificationRounds: string;
  /** 검토 회신 목표 시간(영업시간) */
  replyHours: string;
  /** 사양서 치수 비교 허용 비율. 서버 값은 비율(0.1)이고 화면은 퍼센트(10) */
  tolerancePercent: string;
};

export type ReviewField = keyof ReviewForm;
export type ReviewErrors = Partial<Record<ReviewField, string>>;

export const REVIEW_FIELD_LABEL: Record<ReviewField, string> = {
  quoteTotalKrw: '검토 금액 기준',
  itemQuantity: '검토 수량 기준',
  resinTankLiters: '레진 탱크 용량',
  clarificationRounds: '되물음 최대 횟수',
  replyHours: '회신 목표 시간',
  tolerancePercent: '치수 허용 비율',
};

/**
 * 입력 범위. 서버(backend/src/policy/policy.schema.ts)가 정하는 것은 하한(금액 0 이상, 수량·탱크 용량·회신 시간 양수, 비율 0~1)과
 * 되물음 횟수의 1~10(저장할 때만)이다. 나머지 상한은 엉뚱한 큰 값이 판정을 깨뜨리지 않게 화면에서 거는 한도다.
 * - 수량: 견적 품목 하나의 수량이 1~10,000개(backend/src/pricing/pricing-engine.ts)라 이보다 큰 기준은 적용될 수 없다
 * - 탱크 용량: 소수 3자리(1mL = 1,000mm³)까지, 100L 이하
 * - 회신 시간: 소수 2자리까지, 240영업시간(영업일 약 26일) 이하
 */
export const REVIEW_LIMITS = {
  itemQuantity: 10_000,
  resinTankLiters: 100,
  resinTankDigits: 3,
  clarificationRounds: { min: 1, max: 10 },
  replyHours: 240,
  replyDigits: 2,
  tolerancePercent: 100,
  percentDigits: 4,
} as const;

const RULES: Record<ReviewField, NumberRule> = {
  quoteTotalKrw: { integer: true, max: POLICY_LIMITS.reviewQuoteTotalKrw },
  itemQuantity: {
    integer: true,
    moreThan: 0,
    max: REVIEW_LIMITS.itemQuantity,
  },
  resinTankLiters: {
    moreThan: 0,
    max: REVIEW_LIMITS.resinTankLiters,
    digits: REVIEW_LIMITS.resinTankDigits,
  },
  clarificationRounds: {
    integer: true,
    moreThan: REVIEW_LIMITS.clarificationRounds.min - 1,
    max: REVIEW_LIMITS.clarificationRounds.max,
  },
  replyHours: {
    moreThan: 0,
    max: REVIEW_LIMITS.replyHours,
    digits: REVIEW_LIMITS.replyDigits,
  },
  tolerancePercent: {
    max: REVIEW_LIMITS.tolerancePercent,
    digits: REVIEW_LIMITS.percentDigits,
  },
};

/** mm³를 입력 칸에 보일 리터 글자로 바꾼다 (5,000,000 → '5'). 부동소수 오차는 소수 6자리 반올림으로 없앤다 */
export function litersText(mm3: number): string {
  return String(Number((mm3 / MM3_PER_LITER).toFixed(6)));
}

/** 리터를 서버가 받는 mm³로 바꾼다. 소수 3자리까지만 받으므로 mm³는 정수다 */
export function mm3FromLiters(liters: number): number {
  return Math.round(liters * MM3_PER_LITER);
}

export function reviewToForm(setting: ReviewSetting): ReviewForm {
  return {
    quoteTotalKrw: String(setting.quote_total_krw_gte),
    itemQuantity: String(setting.item_quantity_gte),
    resinTankLiters: litersText(setting.resin_tank_mm3),
    clarificationRounds: String(setting.ai_clarification_max_rounds),
    replyHours: String(setting.reply_target_business_hours),
    tolerancePercent: percentText(setting.dimension_tolerance),
  };
}

export type ReviewResult =
  { ok: true; value: ReviewSetting } | { ok: false; errors: ReviewErrors };

/**
 * 입력을 서버 형식으로 바꾼다. 설정은 값 전체를 교체하므로 이 폼에 없는 항목(주의·금지 키워드)과
 * 고치지 않은 칸은 처음 값을 그대로 담는다(리터·퍼센트 변환의 반올림이 모르는 사이에 값을 바꾸지 않게).
 * 되물음 횟수만은 고치지 않아도 검사한다: 서버가 저장할 때 1~10만 받아, 옛 스냅샷의 범위 밖 값을 그대로 보내면 거절되기 때문이다.
 */
export function validateReviewForm(
  form: ReviewForm,
  initial: ReviewSetting,
): ReviewResult {
  const start = reviewToForm(initial);
  const errors: ReviewErrors = {};

  const read = (
    field: ReviewField,
    original: number,
    convert: (value: number) => number = (value) => value,
    alwaysCheck = false,
  ): number => {
    const text = form[field].trim();
    if (!alwaysCheck && text === start[field]) return original;
    const parsed = numberError(text, RULES[field]);
    if (typeof parsed === 'string') {
      errors[field] = parsed;
      return 0;
    }
    return convert(parsed);
  };

  const quoteTotal = read('quoteTotalKrw', initial.quote_total_krw_gte);
  const itemQuantity = read('itemQuantity', initial.item_quantity_gte);
  const resinTank = read(
    'resinTankLiters',
    initial.resin_tank_mm3,
    mm3FromLiters,
  );
  const rounds = read(
    'clarificationRounds',
    initial.ai_clarification_max_rounds,
    undefined,
    true,
  );
  const replyHours = read('replyHours', initial.reply_target_business_hours);
  const tolerance = read(
    'tolerancePercent',
    initial.dimension_tolerance,
    ratioFromPercent,
  );

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      ...initial,
      quote_total_krw_gte: quoteTotal,
      item_quantity_gte: itemQuantity,
      resin_tank_mm3: resinTank,
      ai_clarification_max_rounds: rounds,
      reply_target_business_hours: replyHours,
      dimension_tolerance: tolerance,
    },
  };
}

export function changedReviewFormFields(
  form: ReviewForm,
  initial: ReviewForm,
): ReviewField[] {
  return (Object.keys(REVIEW_FIELD_LABEL) as ReviewField[]).filter(
    (field) => form[field].trim() !== initial[field].trim(),
  );
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용). 키워드는 다른 대화상자의 칸이라 여기에 없고 general로 간다 */
export const REVIEW_SERVER_FIELDS = {
  quote_total_krw_gte: 'quoteTotalKrw',
  item_quantity_gte: 'itemQuantity',
  resin_tank_mm3: 'resinTankLiters',
  ai_clarification_max_rounds: 'clarificationRounds',
  reply_target_business_hours: 'replyHours',
  dimension_tolerance: 'tolerancePercent',
} as const satisfies Record<string, ReviewField>;
