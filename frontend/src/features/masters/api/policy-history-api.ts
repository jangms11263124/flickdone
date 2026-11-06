import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';

export type PolicyVersions = ApiResponse<'/admin/pricing-policies', 'get'>;
export type PolicyVersion = ApiResponse<
  '/admin/pricing-policies/{version}',
  'get'
>;
export const HISTORY_SIZE = 20;

export function fetchPolicyVersions(
  page: number,
  signal: AbortSignal,
): Promise<PolicyVersions> {
  // 현재 OpenAPI에 query 타입이 누락되어 있으므로 controller의 pageQuerySchema를 따른다.
  return apiRequest<PolicyVersions>('/admin/pricing-policies', {
    query: { page, size: HISTORY_SIZE },
    signal,
  });
}

export function fetchPolicyVersion(
  version: string,
  signal: AbortSignal,
): Promise<PolicyVersion> {
  return apiRequest<PolicyVersion>(
    `/admin/pricing-policies/${encodeURIComponent(version)}`,
    { signal },
  );
}
