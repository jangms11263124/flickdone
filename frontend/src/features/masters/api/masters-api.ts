import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** GET /admin/policy 응답. 비활성 재질·후공정도 포함한다. `version`이 다음 수정 요청의 baseVersion */
export type Policy = ApiResponse<'/admin/policy', 'get'>;
export type Material = Policy['materials'][number];
export type Finish = Policy['finishes'][number];
export type PricingType = Finish['pricingType'];

export type MachineProfile = Policy['machineProfiles'][number];
export type MachinePatch = Omit<
  ApiRequestBody<'/admin/machine-profiles/{code}', 'patch'>,
  'baseVersion' | 'changeNote'
>;

export function addMachine(
  meta: SaveMeta,
  machineProfile: MachineProfile,
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/machine-profiles', 'post'> = {
    ...meta,
    machineProfile,
  };
  return apiRequest<Policy>('/admin/machine-profiles', {
    method: 'POST',
    body,
  });
}

export function patchMachine(
  meta: SaveMeta,
  code: string,
  patch: MachinePatch,
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/machine-profiles/{code}', 'patch'> = {
    ...meta,
    ...patch,
  };
  return apiRequest<Policy>(
    `/admin/machine-profiles/${encodeURIComponent(code)}`,
    { method: 'PATCH', body },
  );
}
export type Settings = Policy['settings'];
/**
 * 화면에서 고치는 설정 키. PRICING·RAG·CALENDAR는 단가 정책 화면(79), REVIEW·DFM은 검토 조건 화면(84·85)이다.
 * ORDER(결제 확인 후 자동 제작 대기)는 단가 정책 화면의 한 카드(89)다. 서버의 설정 키 여섯 개를 모두 화면에서 고칠 수 있다.
 */
export type EditableSettingKey =
  'PRICING' | 'RAG' | 'CALENDAR' | 'REVIEW' | 'DFM' | 'ORDER';
export type PricingSetting = Settings['PRICING'];
export type RagSetting = Settings['RAG'];
export type CalendarSetting = Settings['CALENDAR'];
export type ReviewSetting = Settings['REVIEW'];
export type DfmSetting = Settings['DFM'];
export type OrderSetting = Settings['ORDER'];

export type MaterialPatch = ApiRequestBody<
  '/admin/materials',
  'patch'
>['materials'][number];
export type FinishPatch = ApiRequestBody<
  '/admin/finishes',
  'patch'
>['finishes'][number];

/** 모든 수정 요청에 붙는 공통 값 (docs/api.md 9장). 저장 1번 = 정책 버전 1개 */
export type SaveMeta = { baseVersion: string; changeNote?: string };

/** 저장 공통 값. 변경 사유는 앞뒤 공백을 빼고, 비어 있으면 보내지 않는다 */
export function saveMeta(baseVersion: string, note: string): SaveMeta {
  return {
    baseVersion,
    ...(note.trim() ? { changeNote: note.trim() } : {}),
  };
}

export function fetchPolicy(signal?: AbortSignal): Promise<Policy> {
  return apiRequest<Policy>('/admin/policy', { signal });
}

/**
 * 설정 키 하나의 값을 통째로 바꾼다(부분 병합 없음). 저장 1번 = 정책 버전 1개.
 * `value`는 그 키의 전체 값이어야 하므로 고치지 않은 항목도 현재 값 그대로 담아 보낸다.
 */
export function patchSetting<K extends EditableSettingKey>(
  key: K,
  meta: SaveMeta,
  value: Settings[K],
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/settings/{key}', 'patch'> = {
    ...meta,
    value,
  };
  return apiRequest<Policy>(`/admin/settings/${key}`, {
    method: 'PATCH',
    body,
  });
}

export function addMaterial(
  meta: SaveMeta,
  material: Material,
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/materials', 'post'> = {
    ...meta,
    materials: [material],
  };
  return apiRequest<Policy>('/admin/materials', { method: 'POST', body });
}

export function patchMaterials(
  meta: SaveMeta,
  materials: MaterialPatch[],
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/materials', 'patch'> = {
    ...meta,
    materials,
  };
  return apiRequest<Policy>('/admin/materials', { method: 'PATCH', body });
}

export function addFinish(meta: SaveMeta, finish: Finish): Promise<Policy> {
  const body: ApiRequestBody<'/admin/finishes', 'post'> = {
    ...meta,
    finishes: [finish],
  };
  return apiRequest<Policy>('/admin/finishes', { method: 'POST', body });
}

export function patchFinishes(
  meta: SaveMeta,
  finishes: FinishPatch[],
): Promise<Policy> {
  const body: ApiRequestBody<'/admin/finishes', 'patch'> = {
    ...meta,
    finishes,
  };
  return apiRequest<Policy>('/admin/finishes', { method: 'PATCH', body });
}
