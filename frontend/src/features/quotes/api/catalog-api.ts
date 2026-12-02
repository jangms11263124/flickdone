import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';
import { customerCatalogName } from '../utils/catalog-label';

export type Material = ApiResponse<'/materials', 'get'>['items'][number];
export type Finish = ApiResponse<'/finishes', 'get'>['items'][number];

/** 고를 수 있는 재질 목록. 재질마다 적층 두께 · 후공정 후보가 있다 (GET /materials). 이름의 영어 괄호는 뺀다 */
export async function fetchMaterials(signal?: AbortSignal) {
  const { items } = await apiRequest<ApiResponse<'/materials', 'get'>>(
    '/materials',
    { signal, auth: false },
  );
  return items.map((item) => ({
    ...item,
    name: customerCatalogName(item.name),
  }));
}

/** 후공정 목록. required는 모든 품목에 기본으로 들어간다 (GET /finishes) */
export async function fetchFinishes(signal?: AbortSignal) {
  const { items } = await apiRequest<ApiResponse<'/finishes', 'get'>>(
    '/finishes',
    { signal, auth: false },
  );
  return items.map((item) => ({
    ...item,
    name: customerCatalogName(item.name),
  }));
}
