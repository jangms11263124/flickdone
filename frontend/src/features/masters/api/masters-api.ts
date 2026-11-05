import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** GET /admin/policy 응답. 비활성 재질·후공정도 포함한다. `version`이 다음 수정 요청의 baseVersion */
export type Policy = ApiResponse<'/admin/policy', 'get'>;
export type Material = Policy['materials'][number];
export type Finish = Policy['finishes'][number];
export type PricingType = Finish['pricingType'];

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

export function fetchPolicy(signal?: AbortSignal): Promise<Policy> {
  return apiRequest<Policy>('/admin/policy', { signal });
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
