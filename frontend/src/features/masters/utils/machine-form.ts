import type { MachineProfile, Policy } from '../api/masters-api';
import {
  codeError,
  nameError,
  normalizeCode,
  numberError,
  POLICY_LIMITS,
} from './number-input';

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

export function machineToForm(machine?: MachineProfile): MachineForm {
  return Object.fromEntries(
    MACHINE_FIELDS.map((key) => [
      key,
      machine
        ? key === 'layerHeightsMm'
          ? machine[key].join(', ')
          : String(machine[key])
        : '',
    ]),
  ) as MachineForm;
}

export function validateMachineForm(
  form: MachineForm,
  policy: Policy,
  original?: MachineProfile,
): { ok: true; value: MachineProfile } | { ok: false; errors: MachineErrors } {
  const errors: MachineErrors = {};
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
  const numbers = {} as Record<(typeof MACHINE_NUMBERS)[number], number>;
  for (const key of MACHINE_NUMBERS) {
    const parsed = numberError(form[key], {
      integer: true,
      max: MACHINE_MAX[key],
      ...(key.startsWith('build') ? { moreThan: 0 } : {}),
    });
    if (typeof parsed === 'string') errors[key] = parsed;
    else numbers[key] = parsed;
  }
  const layers: number[] = [];
  for (const text of form.layerHeightsMm.split(',')) {
    const parsed = numberError(text, { moreThan: 0, max: 9.99, digits: 2 });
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
  const defaultLayer = numberError(form.defaultLayerHeightMm, {
    moreThan: 0,
    max: 9.99,
    digits: 2,
  });
  if (typeof defaultLayer === 'string')
    errors.defaultLayerHeightMm = defaultLayer;
  else if (!errors.layerHeightsMm && !layers.includes(defaultLayer)) {
    errors.defaultLayerHeightMm = '지원 레이어 두께 중 하나를 입력해주세요.';
  }
  if (
    original?.code === policy.settings.PRICING.default_machine_code &&
    !errors.layerHeightsMm
  ) {
    // 견적 계산과 같은 교집합: 장비 두께를 numeric(4,2) 형식의 재질 키와 비교한다.
    const unavailable = policy.materials.filter(
      (material) =>
        material.active &&
        !layers.some((height) => height.toFixed(2) in material.secPerLayer),
    );
    if (unavailable.length) {
      const affected =
        unavailable.length === 1
          ? unavailable[0].code
          : `${unavailable[0].code} 외 ${unavailable.length - 1}개 재질`;
      errors.layerHeightsMm = `${affected}에서 고를 수 있는 두께가 없어져요. 각 활성 재질이 지원하는 두께를 하나 이상 포함해주세요.`;
    }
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
  const parts = path.split('.');
  const field =
    parts[0] === 'machineProfiles' && (parts[1] === code || parts[1] === '0')
      ? parts[2]
      : creating
        ? parts[0] === 'machineProfile'
          ? parts[1]
          : undefined
        : parts[0];
  return MACHINE_FIELDS.find((key) => key === field);
}
