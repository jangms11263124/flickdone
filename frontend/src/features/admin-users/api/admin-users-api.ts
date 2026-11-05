import { apiRequest } from '@/lib/api';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

export type AdminUserListQuery = ApiQuery<'/admin/users', 'get'>;
export type AdminUserPage = ApiResponse<'/admin/users', 'get'>;
export type AdminUser = AdminUserPage['items'][number];

/** 사용자 목록 (GET /admin/users). ADMIN 전용, 탈퇴 계정은 빠지고 최신순 (docs/api.md 9장) */
export function fetchAdminUsers(
  query: AdminUserListQuery = {},
  signal?: AbortSignal,
): Promise<AdminUserPage> {
  return apiRequest<AdminUserPage>('/admin/users', { query, signal });
}
