import { isApiError, NETWORK_ERROR } from '@/lib/api';

/** 400 VALIDATION_FAILED의 `details.fields` 한 건 (docs/api.md 0장) */
export type ServerIssue = { path: string; reason: string };

/** 저장 요청이 실패한 이유. 화면은 이 분류로 안내 문구와 다음 행동을 정한다 */
export type SaveFailure =
  | { kind: 'conflict' }
  | { kind: 'forbidden' }
  | { kind: 'login' }
  | { kind: 'validation'; issues: ServerIssue[] }
  | { kind: 'network' }
  | { kind: 'unknown' };

export function classifySaveError(error: unknown): SaveFailure {
  if (!isApiError(error)) return { kind: 'unknown' };
  if (error.code === NETWORK_ERROR) return { kind: 'network' };
  if (error.status === 409 && error.code === 'POLICY_VERSION_CONFLICT') {
    return { kind: 'conflict' };
  }
  if (error.status === 403) return { kind: 'forbidden' };
  if (error.status === 401) return { kind: 'login' };
  if (error.status === 400 && error.code === 'VALIDATION_FAILED') {
    return { kind: 'validation', issues: readIssues(error.details) };
  }
  return { kind: 'unknown' };
}

function readIssues(details: Record<string, unknown>): ServerIssue[] {
  const fields = details.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((item): ServerIssue[] => {
    if (typeof item !== 'object' || item === null) return [];
    const { path, reason } = item as Record<string, unknown>;
    return typeof path === 'string' && typeof reason === 'string'
      ? [{ path, reason }]
      : [];
  });
}

export const SAVE_FAILURE_MESSAGE: Record<
  Exclude<SaveFailure['kind'], 'validation'>,
  string
> = {
  conflict:
    '다른 관리자가 먼저 정책을 저장했어요. 최신 정책을 다시 불러온 뒤 변경 내용을 확인하고 저장해주세요.',
  forbidden: '정책을 수정할 권한이 없어요. 관리자 계정으로 로그인해주세요.',
  login: '로그인이 만료됐어요. 다시 로그인해주세요.',
  network: '서버에 연결하지 못했어요. 연결을 확인하고 다시 시도해주세요.',
  unknown: '저장하지 못했어요. 잠시 후 다시 시도해주세요.',
};

export type MappedIssues<F extends string> = {
  /** 입력 칸에 붙일 오류 */
  fields: Partial<Record<F, string>>;
  /** 칸에 붙일 수 없는 오류(정책 전체 규칙 등) */
  general: string[];
};

/**
 * 서버 오류 경로를 입력 칸에 연결한다.
 * 형식: `materials.<코드 또는 순번>.<필드>[.<하위>]` (본문 형식 오류는 순번, 저장 시 규칙 오류는 코드)
 * 한 번에 한 건만 보내므로 순번은 0이다. 다른 항목의 오류(예: 다른 재질의 허용 후공정)는 칸에 붙이지 않는다.
 * @param scope 'materials' 또는 'finishes'
 * @param itemCode 지금 저장하는 항목의 코드
 * @param fieldOf 서버 필드 이름 → 화면 입력 칸. 모르는 이름은 general로 보낸다
 */
export function mapServerIssues<F extends string>(
  issues: readonly ServerIssue[],
  scope: 'materials' | 'finishes',
  itemCode: string,
  fieldOf: Readonly<Record<string, F>>,
): MappedIssues<F> {
  const fields: Partial<Record<F, string>> = {};
  const general: string[] = [];
  for (const { path, reason } of issues) {
    const [head, key, field] = path.split('.');
    const mine = key === '0' || key === itemCode;
    const target = head === scope && mine && field ? fieldOf[field] : undefined;
    if (target && !fields[target]) fields[target] = reason;
    else if (!general.includes(reason)) general.push(reason);
  }
  return { fields, general };
}

/**
 * 설정 저장(PATCH /admin/settings/{key}) 오류 경로를 입력 칸에 연결한다.
 * 형식: 본문 형식 오류는 `value.<필드>[.<순번>.<하위>]`, 저장 시 규칙 오류는 `settings.<KEY>.<필드>`.
 * 다른 키·다른 항목(장비 등)의 오류와 모르는 이름은 칸에 붙이지 않고 general로 보낸다.
 * @param key 지금 저장하는 설정 키
 * @param fieldOf 서버 필드 이름 → 화면 입력 칸
 */
export function mapSettingIssues<F extends string>(
  issues: readonly ServerIssue[],
  key: string,
  fieldOf: Readonly<Record<string, F>>,
): MappedIssues<F> {
  const fields: Partial<Record<F, string>> = {};
  const general: string[] = [];
  for (const { path, reason } of issues) {
    const parts = path.split('.');
    let name: string | undefined;
    if (parts[0] === 'value') name = parts[1];
    else if (parts[0] === 'settings' && parts[1] === key) name = parts[2];
    const target = name ? fieldOf[name] : undefined;
    if (target && !fields[target]) fields[target] = reason;
    else if (!general.includes(reason)) general.push(reason);
  }
  return { fields, general };
}

/** 재질 서버 필드 이름 → 재질 입력 칸 */
export const MATERIAL_SERVER_FIELDS = {
  code: 'code',
  name: 'name',
  pricePerCm3Krw: 'pricePerCm3Krw',
  densityGCm3: 'densityGCm3',
  supportFactor: 'supportFactor',
  minWallMm: 'minWallMm',
  secPerLayer: 'layers',
  finishesAllowed: 'finishesAllowed',
  active: 'active',
} as const;

/** 후공정 서버 필드 이름 → 후공정 입력 칸 */
export const FINISH_SERVER_FIELDS = {
  code: 'code',
  name: 'name',
  required: 'required',
  pricingType: 'pricingType',
  baseKrw: 'baseKrw',
  krwPerCm2: 'krwPerCm2',
  overhangMultiplier: 'overhangMultiplier',
  leadTimeAddDays: 'leadTimeAddDays',
  active: 'active',
} as const;
