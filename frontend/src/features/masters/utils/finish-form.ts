import type {
  Finish,
  FinishPatch,
  Material,
  PricingType,
} from '../api/masters-api';
import {
  codeError,
  POLICY_LIMITS,
  nameError,
  normalizeCode,
  numberError,
  type NumberRule,
} from './number-input';

/** 입력 칸 값은 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type FinishForm = {
  code: string;
  name: string;
  required: boolean;
  pricingType: PricingType;
  baseKrw: string;
  krwPerCm2: string;
  overhangMultiplier: string;
  leadTimeAddDays: string;
  active: boolean;
};

export type FinishField =
  | 'code'
  | 'name'
  | 'required'
  | 'pricingType'
  | 'baseKrw'
  | 'krwPerCm2'
  | 'overhangMultiplier'
  | 'leadTimeAddDays'
  | 'active';
export type FinishErrors = Partial<Record<FinishField, string>>;

export const FINISH_FIELD_LABEL: Record<FinishField, string> = {
  code: '코드',
  name: '이름',
  required: '필수 여부',
  pricingType: '비용 방식',
  baseKrw: '품목당 비용',
  krwPerCm2: 'cm²당 비용',
  overhangMultiplier: '오버행 배수',
  leadTimeAddDays: '추가 납기',
  active: '사용 여부',
};

/** 비용 방식 (docs/pricing-formula.md 8번) */
export const PRICING_TYPE_LABEL: Record<PricingType, string> = {
  PER_ITEM: '품목당 고정 비용',
  PER_SURFACE: '표면적 비례 비용',
};

export function emptyFinishForm(): FinishForm {
  return {
    code: '',
    name: '',
    required: false,
    pricingType: 'PER_SURFACE',
    baseKrw: '0',
    krwPerCm2: '0',
    overhangMultiplier: '1',
    leadTimeAddDays: '0',
    active: true,
  };
}

export function finishToForm(finish: Finish): FinishForm {
  return {
    code: finish.code,
    name: finish.name,
    required: finish.required,
    pricingType: finish.pricingType,
    baseKrw: String(finish.baseKrw),
    krwPerCm2: String(finish.krwPerCm2),
    overhangMultiplier: String(finish.overhangMultiplier),
    leadTimeAddDays: String(finish.leadTimeAddDays),
    active: finish.active,
  };
}

type ValidationContext = {
  mode: 'create' | 'edit';
  /** 이미 쓰고 있는 후공정 코드(추가할 때 중복 검사) */
  takenCodes: readonly string[];
  materials: readonly Material[];
};

export type FinishValidation =
  { ok: true; value: Finish } | { ok: false; errors: FinishErrors };

const BASE_KRW: NumberRule = {
  integer: true,
  max: POLICY_LIMITS.finishBaseKrw,
};
const KRW_PER_CM2: NumberRule = {
  integer: true,
  max: POLICY_LIMITS.finishKrwPerCm2,
};
const OVERHANG: NumberRule = { max: 99.99, digits: 2 };
const LEAD_DAYS: NumberRule = { integer: true, max: 365 };

/**
 * 후공정 입력 검증. 서버 규칙(policy.schema.ts, policy-edit.ts)과 같은 기준으로 먼저 걸러
 * 서버까지 가지 않고 필드 옆에 오류를 보여 준다. 서버가 최종 판단하므로 통과해도 400이 나올 수 있다.
 */
export function validateFinishForm(
  form: FinishForm,
  { mode, takenCodes, materials }: ValidationContext,
): FinishValidation {
  const errors: FinishErrors = {};
  const read = (field: FinishField, text: string, rule: NumberRule) => {
    const result = numberError(text, rule);
    if (typeof result === 'string') errors[field] = result;
    return typeof result === 'number' ? result : 0;
  };

  const code = mode === 'create' ? normalizeCode(form.code) : form.code;
  if (mode === 'create') {
    const message = codeError(code, takenCodes);
    if (message) errors.code = message;
  }
  const nameMessage = nameError(form.name);
  if (nameMessage) errors.name = nameMessage;

  const baseKrw = read('baseKrw', form.baseKrw, BASE_KRW);
  const krwPerCm2 = read('krwPerCm2', form.krwPerCm2, KRW_PER_CM2);
  const overhangMultiplier = read(
    'overhangMultiplier',
    form.overhangMultiplier,
    OVERHANG,
  );
  const leadTimeAddDays = read(
    'leadTimeAddDays',
    form.leadTimeAddDays,
    LEAD_DAYS,
  );

  if (form.required && !form.active) {
    errors.active = '필수 후공정은 비활성화할 수 없어요.';
  }
  const requiredMessage = requiredFinishError(form, mode, materials);
  if (requiredMessage) errors.required = requiredMessage;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name: form.name.trim(),
      required: form.required,
      pricingType: form.pricingType,
      baseKrw,
      krwPerCm2,
      overhangMultiplier,
      leadTimeAddDays,
      active: form.active,
    },
  };
}

/**
 * 활성 재질은 모두 필수 후공정을 허용해야 저장된다(서버 검증).
 * 후공정 추가 요청은 재질을 함께 바꾸지 못하므로, 새 후공정을 처음부터 필수로 둘 수는 없다.
 */
function requiredFinishError(
  form: FinishForm,
  mode: 'create' | 'edit',
  materials: readonly Material[],
): string | null {
  if (!form.required || !form.active) return null;
  const activeMaterials = materials.filter((m) => m.active);
  if (mode === 'create') {
    return activeMaterials.length > 0
      ? '새 후공정은 필수로 바로 추가할 수 없어요. 필수 없이 추가하고 재질의 허용 후공정에 넣은 뒤 필수로 바꿔주세요.'
      : null;
  }
  const lacking = activeMaterials.filter(
    (m) => !m.finishesAllowed.includes(form.code),
  );
  return lacking.length > 0
    ? `허용 후공정에 이 후공정이 없는 재질이 있어요: ${lacking.map((m) => m.name).join(', ')}. 재질에 먼저 넣어주세요.`
    : null;
}

/** 입력 중인 폼이 처음 값과 달라진 항목(저장 전 "바꾼 항목" 표시용) */
export function changedFinishFormFields(
  form: FinishForm,
  initial: FinishForm,
): FinishField[] {
  const texts = [
    'name',
    'baseKrw',
    'krwPerCm2',
    'overhangMultiplier',
    'leadTimeAddDays',
  ] as const;
  const changed: FinishField[] = texts.filter(
    (key) => form[key].trim() !== initial[key].trim(),
  );
  if (form.required !== initial.required) changed.push('required');
  if (form.pricingType !== initial.pricingType) changed.push('pricingType');
  return changed;
}

/** 바뀐 항목. 코드는 바꿀 수 없어 포함하지 않는다 */
export function changedFinishFields(
  before: Finish,
  after: Finish,
): FinishField[] {
  const checks: [FinishField, boolean][] = [
    ['name', before.name !== after.name],
    ['required', before.required !== after.required],
    ['pricingType', before.pricingType !== after.pricingType],
    ['baseKrw', before.baseKrw !== after.baseKrw],
    ['krwPerCm2', before.krwPerCm2 !== after.krwPerCm2],
    [
      'overhangMultiplier',
      before.overhangMultiplier !== after.overhangMultiplier,
    ],
    ['leadTimeAddDays', before.leadTimeAddDays !== after.leadTimeAddDays],
    ['active', before.active !== after.active],
  ];
  return checks.filter(([, changed]) => changed).map(([field]) => field);
}

/** PATCH 본문의 후공정 한 건: code + 바뀐 항목만 */
export function finishPatch(before: Finish, after: Finish): FinishPatch {
  const patch: FinishPatch = { code: before.code };
  for (const field of changedFinishFields(before, after)) {
    if (field === 'name') patch.name = after.name;
    else if (field === 'required') patch.required = after.required;
    else if (field === 'pricingType') patch.pricingType = after.pricingType;
    else if (field === 'baseKrw') patch.baseKrw = after.baseKrw;
    else if (field === 'krwPerCm2') patch.krwPerCm2 = after.krwPerCm2;
    else if (field === 'overhangMultiplier')
      patch.overhangMultiplier = after.overhangMultiplier;
    else if (field === 'leadTimeAddDays')
      patch.leadTimeAddDays = after.leadTimeAddDays;
    else if (field === 'active') patch.active = after.active;
  }
  return patch;
}
