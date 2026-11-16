import type { Finish, Material, MaterialPatch } from '../api/masters-api';
import {
  codeError,
  POLICY_LIMITS,
  nameError,
  normalizeCode,
  numberError,
  type NumberRule,
} from './number-input';

/** 레이어 두께(mm)별 레이어당 출력 시간(초) 한 줄 */
export type LayerRow = { height: string; seconds: string };

/** 입력 칸 값은 모두 문자열로 들고 있다가 저장할 때 숫자로 바꾼다 */
export type MaterialForm = {
  code: string;
  name: string;
  pricePerCm3Krw: string;
  densityGCm3: string;
  supportFactor: string;
  minWallMm: string;
  layers: LayerRow[];
  finishesAllowed: string[];
  active: boolean;
};

export type MaterialField =
  | 'code'
  | 'name'
  | 'pricePerCm3Krw'
  | 'densityGCm3'
  | 'supportFactor'
  | 'minWallMm'
  | 'layers'
  | 'finishesAllowed'
  | 'active';
export type MaterialErrors = Partial<Record<MaterialField, string>>;

export const MATERIAL_FIELD_LABEL: Record<MaterialField, string> = {
  code: '코드',
  name: '이름',
  pricePerCm3Krw: 'cm³당 단가',
  densityGCm3: '밀도',
  supportFactor: '서포트 계수',
  minWallMm: '최소 벽 두께',
  layers: '레이어 두께별 출력 시간',
  finishesAllowed: '허용 후공정',
  active: '사용 여부',
};

export function emptyMaterialForm(finishes: readonly Finish[]): MaterialForm {
  return {
    code: '',
    name: '',
    pricePerCm3Krw: '',
    densityGCm3: '',
    supportFactor: '',
    minWallMm: '',
    layers: [{ height: '', seconds: '' }],
    // 필수 후공정은 허용 목록에서 빠지면 저장되지 않으니 처음부터 골라 둔다
    finishesAllowed: finishes.filter((f) => f.required).map((f) => f.code),
    active: true,
  };
}

export function materialToForm(material: Material): MaterialForm {
  return {
    code: material.code,
    name: material.name,
    pricePerCm3Krw: String(material.pricePerCm3Krw),
    densityGCm3: String(material.densityGCm3),
    supportFactor: String(material.supportFactor),
    minWallMm: String(material.minWallMm),
    layers: Object.entries(material.secPerLayer)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([height, seconds]) => ({ height, seconds: String(seconds) })),
    finishesAllowed: [...material.finishesAllowed],
    active: material.active,
  };
}

/** 서버가 쓰는 레이어 두께 키 형식(소수 둘째 자리)으로 맞춘다. 예: 0.1 → '0.10' */
export const layerKey = (height: number) => height.toFixed(2);

type ValidationContext = {
  mode: 'create' | 'edit';
  /** 이미 쓰고 있는 재질 코드(추가할 때 중복 검사) */
  takenCodes: readonly string[];
  finishes: readonly Finish[];
};

export type MaterialValidation =
  { ok: true; value: Material } | { ok: false; errors: MaterialErrors };

// 범위는 서버 검증(backend/src/policy/policy.schema.ts)과 같다
const PRICE: NumberRule = {
  integer: true,
  max: POLICY_LIMITS.materialPricePerCm3Krw,
};
const DENSITY: NumberRule = { moreThan: 0, max: 999.999, digits: 3 };
const SUPPORT: NumberRule = { max: 99.999, digits: 3 };
const WALL: NumberRule = { moreThan: 0, max: 99.99, digits: 2 };

/**
 * 재질 입력 검증. 서버 규칙(policy.schema.ts, policy-edit.ts)과 같은 기준으로 먼저 걸러
 * 서버까지 가지 않고 필드 옆에 오류를 보여 준다. 서버가 최종 판단하므로 통과해도 400이 나올 수 있다.
 */
export function validateMaterialForm(
  form: MaterialForm,
  { mode, takenCodes, finishes }: ValidationContext,
): MaterialValidation {
  const errors: MaterialErrors = {};
  const read = (field: MaterialField, text: string, rule: NumberRule) => {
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

  const pricePerCm3Krw = read('pricePerCm3Krw', form.pricePerCm3Krw, PRICE);
  const densityGCm3 = read('densityGCm3', form.densityGCm3, DENSITY);
  const supportFactor = read('supportFactor', form.supportFactor, SUPPORT);
  const minWallMm = read('minWallMm', form.minWallMm, WALL);

  const secPerLayer: Record<string, number> = {};
  const layerMessage = collectLayers(form.layers, secPerLayer);
  if (layerMessage) errors.layers = layerMessage;

  const missing = finishes.filter(
    (f) => f.required && !form.finishesAllowed.includes(f.code),
  );
  if (form.active && missing.length > 0) {
    errors.finishesAllowed = `필수 후공정은 모두 허용해야 해요: ${missing.map((f) => f.name).join(', ')}`;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name: form.name.trim(),
      pricePerCm3Krw,
      densityGCm3,
      supportFactor,
      minWallMm,
      secPerLayer,
      // 후공정 목록 순서대로 정렬해 보낸다
      finishesAllowed: finishes
        .map((f) => f.code)
        .filter((c) => form.finishesAllowed.includes(c)),
      active: form.active,
    },
  };
}

/** 레이어 줄을 secPerLayer로 모은다. 오류가 있으면 첫 오류 문구를 돌려준다 */
function collectLayers(
  rows: readonly LayerRow[],
  into: Record<string, number>,
): string | null {
  if (rows.length === 0) return '레이어 두께를 1개 이상 입력해주세요.';
  for (const [index, row] of rows.entries()) {
    const position = `${index + 1}번째 줄`;
    const height = numberError(row.height, {
      prefix: `${position} 레이어 두께`,
      moreThan: 0,
      max: 9.99,
      digits: 2,
    });
    if (typeof height === 'string') return height;
    const seconds = numberError(row.seconds, {
      prefix: `${position} 출력 시간`,
      moreThan: 0,
    });
    if (typeof seconds === 'string') return seconds;
    const key = layerKey(height);
    if (key in into) return `레이어 두께 ${key}mm가 두 번 들어 있어요.`;
    into[key] = seconds;
  }
  return null;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length &&
  [...a].sort().join('\0') === [...b].sort().join('\0');

const layerSignature = (layers: Material['secPerLayer']) =>
  Object.entries(layers)
    .map(([height, seconds]) => `${layerKey(Number(height))}:${seconds}`)
    .sort()
    .join('|');

/** 입력 중인 폼이 처음 값과 달라진 항목(저장 전 "바꾼 항목" 표시용) */
export function changedMaterialFormFields(
  form: MaterialForm,
  initial: MaterialForm,
): MaterialField[] {
  const texts = [
    'name',
    'pricePerCm3Krw',
    'densityGCm3',
    'supportFactor',
    'minWallMm',
  ] as const;
  const changed: MaterialField[] = texts.filter(
    (key) => form[key].trim() !== initial[key].trim(),
  );
  const rows = (layers: readonly LayerRow[]) =>
    JSON.stringify(layers.map((r) => [r.height.trim(), r.seconds.trim()]));
  if (rows(form.layers) !== rows(initial.layers)) changed.push('layers');
  if (!sameList(form.finishesAllowed, initial.finishesAllowed)) {
    changed.push('finishesAllowed');
  }
  return changed;
}

/** 바뀐 항목. 코드는 바꿀 수 없어 포함하지 않는다 */
export function changedMaterialFields(
  before: Material,
  after: Material,
): MaterialField[] {
  const checks: [MaterialField, boolean][] = [
    ['name', before.name !== after.name],
    ['pricePerCm3Krw', before.pricePerCm3Krw !== after.pricePerCm3Krw],
    ['densityGCm3', before.densityGCm3 !== after.densityGCm3],
    ['supportFactor', before.supportFactor !== after.supportFactor],
    ['minWallMm', before.minWallMm !== after.minWallMm],
    [
      'layers',
      layerSignature(before.secPerLayer) !== layerSignature(after.secPerLayer),
    ],
    [
      'finishesAllowed',
      !sameList(before.finishesAllowed, after.finishesAllowed),
    ],
    ['active', before.active !== after.active],
  ];
  return checks.filter(([, changed]) => changed).map(([field]) => field);
}

/** PATCH 본문의 재질 한 건: code + 바뀐 항목만 */
export function materialPatch(
  before: Material,
  after: Material,
): MaterialPatch {
  const patch: MaterialPatch = { code: before.code };
  for (const field of changedMaterialFields(before, after)) {
    if (field === 'name') patch.name = after.name;
    else if (field === 'pricePerCm3Krw')
      patch.pricePerCm3Krw = after.pricePerCm3Krw;
    else if (field === 'densityGCm3') patch.densityGCm3 = after.densityGCm3;
    else if (field === 'supportFactor')
      patch.supportFactor = after.supportFactor;
    else if (field === 'minWallMm') patch.minWallMm = after.minWallMm;
    else if (field === 'layers') patch.secPerLayer = after.secPerLayer;
    else if (field === 'finishesAllowed')
      patch.finishesAllowed = after.finishesAllowed;
    else if (field === 'active') patch.active = after.active;
  }
  return patch;
}
