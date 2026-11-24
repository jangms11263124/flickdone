import type {
  Finish,
  Material,
  Policy,
} from '@/features/masters/api/masters-api';
import type {
  ReviewAdjustInput,
  ReviewAdjustItem,
  ReviewTaskDetail,
} from '../types';

type Item = ReviewTaskDetail['items'][number];
export type AdjustOrientation = NonNullable<Item['options']['orientation']>;

/** 출력 방향 선택지 (명세의 orientation enum) */
export const ADJUST_ORIENTATIONS: AdjustOrientation[] = [
  'ORIGINAL',
  'X_UP',
  'Y_UP',
];

/** 서버 검증과 같은 범위 (docs/api.md 6장 adjust, backend review-task.schema.ts) */
export const ADJUST_LIMITS = {
  quantity: { min: 1, max: 10_000 },
  unitPrice: { min: 1, max: 100_000_000 },
  leadTimeBusinessDays: { min: 1, max: 365 },
  text: 2_000,
} as const;

/** 입력 칸의 글자 값. 빈 문자열은 "정하지 않음" */
export type AdjustItemForm = {
  materialCode: string;
  quantity: string;
  /** 필수가 아닌 후공정만. 필수 후공정은 가격 엔진이 자동으로 넣는다 */
  finishCodes: string[];
  /** 빈 문자열이면 기본 두께 */
  layerHeightMm: string;
  unitPrice: string;
  leadTimeBusinessDays: string;
  orientation: '' | AdjustOrientation;
};

export type AdjustField = keyof AdjustItemForm;
export type AdjustItemErrors = Partial<Record<AdjustField, string>>;

/** 입력과 상관없이 품목에서 정해지는 성격 */
export type AdjustItemKind = {
  /**
   * 계산하지 못한 품목. 옵션·단가·납기·출력 방향이 모두 필수이고 항상 요청에 넣는다.
   * 계산한 품목은 납기·방향을 엔진이 정하므로 보내지 않는다.
   */
  manual: boolean;
  /** 고객 요청 원문이 남은 품목. 옵션을 정하지 않고 두면 서버가 400이라 옵션을 항상 보낸다 */
  needsOptions: boolean;
  /** 지금 단가가 수동(MANUAL)이다. 단가를 다시 보내지 않으면 엔진 단가로 바뀐다 */
  manualPrice: boolean;
};

/** 접수 당시 사유로 수동 단가를 고를 때: 분석 실패 · 측정을 끝까지 못 한 복잡한 모델 */
const MANUAL_REASONS = new Set(['ANALYSIS_FAILED', 'COMPLEX_MODEL']);

/**
 * 현재 조정에 필요한 입력은 서버의 최신 분석 판정을 따른다.
 * 이전 서버의 상세 응답에는 adjustmentMode가 없어 접수 당시 사유를 쓴다.
 */
export function adjustItemKind(
  item: Item,
  reasons: ReviewTaskDetail['reasons'],
): AdjustItemKind {
  return {
    manual:
      item.adjustmentMode === 'MANUAL' ||
      (item.adjustmentMode == null &&
        reasons.some(
          (reason) =>
            MANUAL_REASONS.has(reason.code) && reason.itemNo === item.itemNo,
        )),
    needsOptions: Boolean(
      item.requestedMaterialText?.trim() || item.requestedFinishText?.trim(),
    ),
    manualPrice: item.pricingSource === 'MANUAL',
  };
}

/** 정책에서 운영자가 고를 수 있는 값 */
export function activeMaterials(policy: Policy): Material[] {
  return policy.materials.filter((material) => material.active);
}

/** 가격 엔진이 항상 넣는 후공정 (활성·필수) */
export function requiredFinishes(policy: Policy): Finish[] {
  return policy.finishes.filter((finish) => finish.active && finish.required);
}

/** 그 재질에서 고를 수 있는 후공정: 허용 ∩ 활성, 필수는 뺀다 */
export function selectableFinishes(
  policy: Policy,
  materialCode: string,
): Finish[] {
  const material = policy.materials.find((m) => m.code === materialCode);
  if (!material) return [];
  return policy.finishes.filter(
    (finish) =>
      finish.active &&
      !finish.required &&
      material.finishesAllowed.includes(finish.code),
  );
}

/** 레이어 두께 = 재질이 지원하는 두께 ∩ 기본 장비 두께 (서버 selectableLayerHeights와 같다, docs/erd.md 8.5) */
export function selectableLayerHeights(
  policy: Policy,
  materialCode: string,
): number[] {
  const material = policy.materials.find((m) => m.code === materialCode);
  const machine = policy.machineProfiles.find(
    (m) => m.code === policy.settings.PRICING.default_machine_code,
  );
  if (!material || !machine) return [];
  return machine.layerHeightsMm
    .filter((height) => height.toFixed(2) in material.secPerLayer)
    .sort((a, b) => a - b);
}

const text = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

/** 품목의 지금 값으로 채운 입력. 필수 후공정은 입력에서 뺀다 */
export function initialAdjustForm(
  item: Item,
  policy: Policy,
  kind: AdjustItemKind,
): AdjustItemForm {
  const required = new Set(requiredFinishes(policy).map((f) => f.code));
  return {
    materialCode: item.options.materialCode ?? '',
    quantity: text(item.options.quantity),
    finishCodes: item.options.finishCodes.filter((code) => !required.has(code)),
    layerHeightMm: text(item.options.layerHeightMm),
    // 엔진이 계산한 단가는 비워 둔다. 채우면 모든 품목이 수동 단가로 바뀐다
    unitPrice:
      kind.manual || kind.manualPrice ? text(item.price?.unitPrice) : '',
    leadTimeBusinessDays: text(item.leadTimeBusinessDays),
    orientation: item.options.orientation ?? '',
  };
}

/**
 * 재질을 바꾸면 새 재질에서 쓸 수 없는 후공정과 두께를 뺀다
 * (고객 옵션 화면의 fitToMaterial과 같은 규칙)
 */
export function changeMaterial(
  form: AdjustItemForm,
  policy: Policy,
  materialCode: string,
): AdjustItemForm {
  const finishes = new Set(
    selectableFinishes(policy, materialCode).map((f) => f.code),
  );
  const heights = selectableLayerHeights(policy, materialCode).map(String);
  return {
    ...form,
    materialCode,
    finishCodes: form.finishCodes.filter((code) => finishes.has(code)),
    layerHeightMm: heights.includes(form.layerHeightMm)
      ? form.layerHeightMm
      : '',
  };
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((code) => b.includes(code));

/** 옵션(재질·수량·후공정·두께)이 처음과 다르다. 후공정은 고른 순서를 따지지 않는다 */
export function optionsChanged(
  form: AdjustItemForm,
  initial: AdjustItemForm,
): boolean {
  return (
    form.materialCode !== initial.materialCode ||
    form.quantity.trim() !== initial.quantity ||
    form.layerHeightMm !== initial.layerHeightMm ||
    !sameSet(form.finishCodes, initial.finishCodes)
  );
}

/** 처음 값과 다른 칸 */
export function changedFields(
  form: AdjustItemForm,
  initial: AdjustItemForm,
): AdjustField[] {
  const fields: AdjustField[] = [];
  if (form.materialCode !== initial.materialCode) fields.push('materialCode');
  if (form.quantity.trim() !== initial.quantity) fields.push('quantity');
  if (!sameSet(form.finishCodes, initial.finishCodes))
    fields.push('finishCodes');
  if (form.layerHeightMm !== initial.layerHeightMm)
    fields.push('layerHeightMm');
  if (form.unitPrice.trim() !== initial.unitPrice) fields.push('unitPrice');
  if (form.leadTimeBusinessDays.trim() !== initial.leadTimeBusinessDays)
    fields.push('leadTimeBusinessDays');
  if (form.orientation !== initial.orientation) fields.push('orientation');
  return fields;
}

const INTEGER = /^\d+$/;

/** 정수 칸 검사. 통과하면 숫자, 아니면 오류 문구 */
function integerIn(
  value: string,
  label: string,
  range: { min: number; max: number },
): number | string {
  const trimmed = value.trim();
  if (trimmed === '') return `${label}: 값을 입력해주세요.`;
  if (!INTEGER.test(trimmed)) return `${label}: 소수 없이 정수로 입력해주세요.`;
  const number = Number(trimmed);
  if (number < range.min || number > range.max)
    return `${label}: ${range.min.toLocaleString()}~${range.max.toLocaleString()} 사이로 입력해주세요.`;
  return number;
}

/** 이 품목의 옵션을 요청에 넣는가 */
function sendsOptions(
  form: AdjustItemForm,
  initial: AdjustItemForm,
  kind: AdjustItemKind,
) {
  return kind.manual || kind.needsOptions || optionsChanged(form, initial);
}

/** 단가를 요청에 넣는가: 계산하지 못한 품목은 필수, 그 밖에는 입력했을 때만 (수동 단가를 유지하려면 다시 보내야 한다) */
function sendsUnitPrice(form: AdjustItemForm, kind: AdjustItemKind) {
  return kind.manual || form.unitPrice.trim() !== '';
}

/** 이 품목을 요청 목록에 넣는가. 넣지 않은 품목은 서버가 현재 옵션으로 다시 계산한다 */
export function isItemSent(
  form: AdjustItemForm,
  initial: AdjustItemForm,
  kind: AdjustItemKind,
) {
  return sendsOptions(form, initial, kind) || sendsUnitPrice(form, kind);
}

/** 활성 재질에서 고를 수 없는 후공정·두께 오류를 errors에 더한다 */
function addMaterialFitErrors(
  errors: AdjustItemErrors,
  form: AdjustItemForm,
  policy: Policy,
  materialCode: string,
) {
  const allowed = new Set(
    selectableFinishes(policy, materialCode).map((f) => f.code),
  );
  const blocked = form.finishCodes.filter((code) => !allowed.has(code));
  if (blocked.length > 0) {
    const names = blocked
      .map((code) => policy.finishes.find((f) => f.code === code)?.name ?? code)
      .join(', ');
    errors.finishCodes = `이 재질에서 쓸 수 없는 후공정이 있어요: ${names}`;
  }
  if (
    form.layerHeightMm !== '' &&
    !selectableLayerHeights(policy, materialCode)
      .map(String)
      .includes(form.layerHeightMm)
  )
    errors.layerHeightMm = '이 재질과 장비가 함께 지원하는 두께가 아니에요.';
}

/** 옵션(재질·수량·후공정·두께)을 보낼 때의 오류를 errors에 더한다 */
function addOptionErrors(
  errors: AdjustItemErrors,
  form: AdjustItemForm,
  policy: Policy,
) {
  const material = policy.materials.find((m) => m.code === form.materialCode);
  if (form.materialCode === '') errors.materialCode = '재질을 골라주세요.';
  else if (!material?.active)
    errors.materialCode =
      '지금은 쓸 수 없는 재질이에요. 다른 재질을 골라주세요.';
  const quantity = integerIn(form.quantity, '수량', ADJUST_LIMITS.quantity);
  if (typeof quantity === 'string') errors.quantity = quantity;
  if (material?.active)
    addMaterialFitErrors(errors, form, policy, material.code);
}

/** 계산하지 못한 품목에만 있는 납기·출력 방향 오류를 errors에 더한다 */
function addManualErrors(errors: AdjustItemErrors, form: AdjustItemForm) {
  const lead = integerIn(
    form.leadTimeBusinessDays,
    '납기',
    ADJUST_LIMITS.leadTimeBusinessDays,
  );
  if (typeof lead === 'string') errors.leadTimeBusinessDays = lead;
  if (form.orientation === '') errors.orientation = '출력 방향을 골라주세요.';
}

/** 품목 하나의 입력 오류. 서버 검증과 같은 기준이라 서버가 400을 돌려줄 일을 미리 막는다 */
export function validateAdjustItem(
  form: AdjustItemForm,
  initial: AdjustItemForm,
  kind: AdjustItemKind,
  policy: Policy,
): AdjustItemErrors {
  const errors: AdjustItemErrors = {};
  if (sendsOptions(form, initial, kind)) addOptionErrors(errors, form, policy);
  // sendsUnitPrice는 단가를 입력했거나 계산하지 못한 품목일 때다
  if (sendsUnitPrice(form, kind)) {
    const unitPrice = integerIn(
      form.unitPrice,
      '단가',
      ADJUST_LIMITS.unitPrice,
    );
    if (typeof unitPrice === 'string') errors.unitPrice = unitPrice;
  }
  if (kind.manual) addManualErrors(errors, form);
  return errors;
}

/** 조정 사유 오류. 비었거나 너무 길면 문구, 아니면 null */
function reasonErrorOf(trimmedReason: string): string | null {
  if (trimmedReason === '') return '조정 사유를 입력해주세요.';
  if (trimmedReason.length > ADJUST_LIMITS.text)
    return `조정 사유는 ${ADJUST_LIMITS.text.toLocaleString()}자 이하로 적어주세요.`;
  return null;
}

export type AdjustFormInput = {
  itemNo: number;
  form: AdjustItemForm;
  initial: AdjustItemForm;
  kind: AdjustItemKind;
  analysisUpdateAvailable?: boolean;
};

export type AdjustValidation = {
  items: Record<number, AdjustItemErrors>;
  reason: string | null;
  note: string | null;
  /** 입력 오류 없이 바꾼 값과 반영할 분석 결과가 모두 없다 */
  unchanged: boolean;
  valid: boolean;
};

export function validateAdjust(
  inputs: AdjustFormInput[],
  reason: string,
  note: string,
  policy: Policy,
): AdjustValidation {
  const items: Record<number, AdjustItemErrors> = {};
  for (const { itemNo, form, initial, kind } of inputs) {
    const errors = validateAdjustItem(form, initial, kind, policy);
    if (Object.keys(errors).length > 0) items[itemNo] = errors;
  }
  const reasonError = reasonErrorOf(reason.trim());
  const noteError =
    note.trim().length > ADJUST_LIMITS.text
      ? `메모는 ${ADJUST_LIMITS.text.toLocaleString()}자 이하로 적어주세요.`
      : null;
  const hasItemErrors = Object.keys(items).length > 0;
  const unchanged =
    !hasItemErrors &&
    inputs.every(
      ({ form, initial, analysisUpdateAvailable }) =>
        !analysisUpdateAvailable && changedFields(form, initial).length === 0,
    );
  return {
    items,
    reason: reasonError,
    note: noteError,
    unchanged,
    valid: !hasItemErrors && !reasonError && !noteError && !unchanged,
  };
}

/** 요청 본문. 입력은 validateAdjust를 통과한 값이어야 한다 */
export function buildAdjustRequest(
  inputs: AdjustFormInput[],
  reason: string,
  note: string,
): ReviewAdjustInput {
  const items: ReviewAdjustItem[] = [];
  for (const { itemNo, form, initial, kind } of inputs) {
    if (!isItemSent(form, initial, kind)) continue;
    const item: ReviewAdjustItem = { itemNo };
    if (sendsOptions(form, initial, kind)) {
      item.options = {
        materialCode: form.materialCode,
        quantity: Number(form.quantity.trim()),
        finishCodes: form.finishCodes,
        layerHeightMm:
          form.layerHeightMm === '' ? null : Number(form.layerHeightMm),
      };
    }
    if (sendsUnitPrice(form, kind))
      item.unitPrice = Number(form.unitPrice.trim());
    if (kind.manual) {
      item.leadTimeBusinessDays = Number(form.leadTimeBusinessDays.trim());
      item.orientation = form.orientation as AdjustOrientation;
    }
    items.push(item);
  }
  return {
    items,
    reason: reason.trim(),
    ...(note.trim() !== '' && { note: note.trim() }),
  };
}
