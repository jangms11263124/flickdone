import type { MachinePatch, MachineProfile, Policy } from '../api/masters-api';
import {
  codeError,
  nameError,
  normalizeCode,
  numberError,
  POLICY_LIMITS,
} from './number-input';
import type { ServerIssue } from './save-error';

export const MACHINE_LABELS = {
  code: '코드',
  name: '이름',
  buildXMm: '빌드 X (mm)',
  buildYMm: '빌드 Y (mm)',
  buildZMm: '빌드 Z (mm)',
  setupSeconds: '설정 시간 (초)',
  hourlyRateKrw: '시간당 요금 (원)',
  layerHeightsMm: '지원 레이어 두께 (mm)',
  defaultLayerHeightMm: '기본 레이어 두께 (mm)',
} as const;
export type MachineField = keyof typeof MACHINE_LABELS;
export type MachineForm = Record<MachineField, string>;
export type MachineErrors = Partial<Record<MachineField, string>>;
export const MACHINE_FIELDS = Object.keys(MACHINE_LABELS) as MachineField[];
export const MACHINE_NUMBERS = [
  'buildXMm',
  'buildYMm',
  'buildZMm',
  'setupSeconds',
  'hourlyRateKrw',
] as const;

/** 숫자 칸별 상한 (서버 저장 검증과 같다) */
export const MACHINE_MAX: Record<(typeof MACHINE_NUMBERS)[number], number> = {
  buildXMm: POLICY_LIMITS.machineBuildMm,
  buildYMm: POLICY_LIMITS.machineBuildMm,
  buildZMm: POLICY_LIMITS.machineBuildMm,
  setupSeconds: POLICY_LIMITS.machineSetupSeconds,
  hourlyRateKrw: POLICY_LIMITS.machineHourlyRateKrw,
};

/** 장비 값 하나를 입력 칸 글자로 바꾼다. 지원 레이어 두께는 쉼표로 잇는다 */
function machineFieldText(machine: MachineProfile, key: MachineField): string {
  return key === 'layerHeightsMm'
    ? machine[key].join(', ')
    : String(machine[key]);
}

export function machineToForm(machine?: MachineProfile): MachineForm {
  return Object.fromEntries(
    MACHINE_FIELDS.map((key) => [
      key,
      machine ? machineFieldText(machine, key) : '',
    ]),
  ) as MachineForm;
}

type MachineNumbers = Record<(typeof MACHINE_NUMBERS)[number], number>;

/** 레이어 두께 규칙: 0보다 크고 9.99 이하, 소수 2자리까지 */
const LAYER_RULE = { moreThan: 0, max: 9.99, digits: 2 };

/** 코드(추가할 때만 형식·중복)와 이름을 검증해 errors에 넣고 저장할 코드를 돌려준다 */
function checkMachineCodeAndName(
  form: MachineForm,
  policy: Policy,
  original: MachineProfile | undefined,
  errors: MachineErrors,
): string {
  const code = original?.code ?? normalizeCode(form.code);
  const codeProblem = original
    ? null
    : codeError(
        code,
        policy.machineProfiles.map((m) => m.code),
      );
  if (codeProblem) errors.code = codeProblem;
  const nameProblem = nameError(form.name);
  if (nameProblem) errors.name = nameProblem;
  return code;
}

/** 빌드 크기·설정 시간·시간당 요금 칸을 숫자로 읽는다. 오류는 errors에 넣는다 */
function readMachineNumbers(
  form: MachineForm,
  errors: MachineErrors,
): MachineNumbers {
  const numbers = {} as MachineNumbers;
  for (const key of MACHINE_NUMBERS) {
    const parsed = numberError(form[key], {
      integer: true,
      max: MACHINE_MAX[key],
      ...(key.startsWith('build') ? { moreThan: 0 } : {}),
    });
    if (typeof parsed === 'string') errors[key] = parsed;
    else numbers[key] = parsed;
  }
  return numbers;
}

/** 쉼표로 구분한 지원 레이어 두께를 읽는다. 첫 오류(형식·중복)에서 멈추고 errors에 넣는다 */
function readLayerHeights(text: string, errors: MachineErrors): number[] {
  const layers: number[] = [];
  for (const part of text.split(',')) {
    const parsed = numberError(part, LAYER_RULE);
    if (typeof parsed === 'string') {
      errors.layerHeightsMm = parsed;
      break;
    }
    if (layers.includes(parsed)) {
      errors.layerHeightsMm = '레이어 두께가 중복돼요.';
      break;
    }
    layers.push(parsed);
  }
  return layers;
}

/** 기본 레이어 두께를 읽는다. 지원 두께가 올바를 때만 그 안에 있는지 본다 */
function readDefaultLayer(
  text: string,
  layers: readonly number[],
  errors: MachineErrors,
): number | string {
  const defaultLayer = numberError(text, LAYER_RULE);
  if (typeof defaultLayer === 'string')
    errors.defaultLayerHeightMm = defaultLayer;
  else if (!errors.layerHeightsMm && !layers.includes(defaultLayer)) {
    errors.defaultLayerHeightMm = '지원 레이어 두께 중 하나를 입력해주세요.';
  }
  return defaultLayer;
}

/** 기본 장비의 두께로 고를 수 있는 두께가 없어지는 활성 재질이 있으면 그 안내 문구 */
function defaultMachineLayerError(
  layers: readonly number[],
  policy: Policy,
): string | null {
  // 견적 계산과 같은 교집합: 장비 두께를 numeric(4,2) 형식의 재질 키와 비교한다.
  const unavailable = policy.materials.filter(
    (material) =>
      material.active &&
      !layers.some((height) => height.toFixed(2) in material.secPerLayer),
  );
  if (!unavailable.length) return null;
  const affected =
    unavailable.length === 1
      ? unavailable[0].code
      : `${unavailable[0].code} 외 ${unavailable.length - 1}개 재질`;
  return `${affected}에서 고를 수 있는 두께가 없어져요. 각 활성 재질이 지원하는 두께를 하나 이상 포함해주세요.`;
}

export function validateMachineForm(
  form: MachineForm,
  policy: Policy,
  original?: MachineProfile,
): { ok: true; value: MachineProfile } | { ok: false; errors: MachineErrors } {
  const errors: MachineErrors = {};
  const code = checkMachineCodeAndName(form, policy, original, errors);
  const numbers = readMachineNumbers(form, errors);
  const layers = readLayerHeights(form.layerHeightsMm, errors);
  const defaultLayer = readDefaultLayer(
    form.defaultLayerHeightMm,
    layers,
    errors,
  );
  if (
    original?.code === policy.settings.PRICING.default_machine_code &&
    !errors.layerHeightsMm
  ) {
    const message = defaultMachineLayerError(layers, policy);
    if (message) errors.layerHeightsMm = message;
  }
  if (Object.keys(errors).length || typeof defaultLayer === 'string')
    return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name: form.name.trim(),
      ...numbers,
      layerHeightsMm: layers,
      defaultLayerHeightMm: defaultLayer,
      active: original?.active ?? true,
    },
  };
}

export function machineToggleBlock(
  machine: MachineProfile,
  policy: Policy,
): string | null {
  if (!machine.active)
    return machine.layerHeightsMm.includes(machine.defaultLayerHeightMm)
      ? null
      : '편집에서 기본 레이어 두께를 지원 두께에 맞춰주세요.';
  if (machine.code === policy.settings.PRICING.default_machine_code) {
    return '단가 정책에서 기본 장비를 다른 장비로 바꾼 뒤 비활성화해주세요.';
  }
  return policy.machineProfiles.filter((m) => m.active).length <= 1
    ? '활성 장비가 1개 이상 필요해요.'
    : null;
}

/** 생성 본문·PATCH 본문·저장 단계의 서로 다른 오류 경로를 현재 장비에만 연결한다. */
export function machineIssueField(
  path: string,
  code: string,
  creating: boolean,
): MachineField | undefined {
  const field = issueFieldName(path.split('.'), code, creating);
  return MACHINE_FIELDS.find((key) => key === field);
}

/** 오류 경로에서 입력 칸 이름 후보를 고른다. 다른 장비의 오류면 undefined */
function issueFieldName(
  parts: readonly string[],
  code: string,
  creating: boolean,
): string | undefined {
  if (
    parts[0] === 'machineProfiles' &&
    (parts[1] === code || parts[1] === '0')
  ) {
    return parts[2];
  }
  if (!creating) return parts[0];
  return parts[0] === 'machineProfile' ? parts[1] : undefined;
}

/** 서버 검증 오류를 현재 장비의 칸 오류와 칸에 붙일 수 없는 안내로 나눈다 */
export function mapMachineIssues(
  issues: readonly ServerIssue[],
  code: string,
  creating: boolean,
): { fields: MachineErrors; general: string[] } {
  const fields: MachineErrors = {};
  const general: string[] = [];
  for (const issue of issues) {
    const key = machineIssueField(issue.path, code, creating);
    if (key) fields[key] = issue.reason;
    else general.push(issue.reason);
  }
  return { fields, general };
}

/** PATCH 본문: 바뀐 칸만 보낸다. 코드는 경로에 들어가므로 뺀다 */
export function machinePatch(
  changed: readonly MachineField[],
  value: MachineProfile,
): MachinePatch {
  return Object.fromEntries(
    changed.filter((key) => key !== 'code').map((key) => [key, value[key]]),
  );
}
