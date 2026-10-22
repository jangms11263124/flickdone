import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';
import type { SessionUser } from '../types/session';

/** 내 정보 (GET /me) */
export function fetchMe(signal?: AbortSignal): Promise<SessionUser> {
  return apiRequest<SessionUser>('/me', { signal });
}

/** 로그인 묶음 폐기·refresh 쿠키 삭제 (POST /auth/logout). 쿠키로 인증하므로 토큰은 붙이지 않는다 */
export function requestLogout(): Promise<void> {
  return apiRequest<ApiResponse<'/auth/logout', 'post'>>('/auth/logout', {
    method: 'POST',
    auth: false,
  });
}
