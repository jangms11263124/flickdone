import { apiRequest } from '@/lib/api';
import type { ApiQuery, ApiRequestBody, ApiResponse } from '@/shared/types/api';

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

export type AdminUserInvite = ApiRequestBody<'/admin/users/invite', 'post'>;

/**
 * 운영자 초대 (POST /admin/users/invite). INVITED 계정을 만들고 초대 메일(링크 7일)을 보낸다.
 * 메일 발송이 실패해도 201이라 응답만으로는 메일이 갔는지 알 수 없다(docs/api.md 9장)
 */
export function inviteAdminUser(body: AdminUserInvite): Promise<AdminUser> {
  return apiRequest<AdminUser>('/admin/users/invite', {
    method: 'POST',
    body,
  });
}

/** 초대 재발송 (POST /admin/users/{userId}/reinvite, 204). INVITED일 때만, 이전 링크는 폐기된다 */
export function reinviteAdminUser(userId: string): Promise<void> {
  return apiRequest<void>(
    `/admin/users/${encodeURIComponent(userId)}/reinvite`,
    { method: 'POST' },
  );
}

export type AdminUserUpdate = ApiRequestBody<'/admin/users/{userId}', 'patch'>;

/**
 * 역할·상태 변경 (PATCH /admin/users/{userId}). 바뀌면 그 계정의 로그인이 모두 풀린다.
 * 비밀번호를 설정한 적 없는 초대 계정을 다시 활성화하면 응답 상태가 INVITED로 돌아온다 (docs/api.md 9장)
 */
export function updateAdminUser(
  userId: string,
  body: AdminUserUpdate,
): Promise<AdminUser> {
  return apiRequest<AdminUser>(`/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body,
  });
}
