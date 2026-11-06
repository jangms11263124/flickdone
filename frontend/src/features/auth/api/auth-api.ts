import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';
import type { SessionUser } from '../types/session';

/** 로그인·가입 응답. 둘 다 accessToken을 주고 refresh 쿠키를 심는다 */
export type AuthSession = ApiResponse<'/auth/login', 'post'>;

/** 로그인 (POST /auth/login). 공개 API라 토큰을 붙이지 않는다 */
export function requestLogin(
  body: ApiRequestBody<'/auth/login', 'post'>,
): Promise<AuthSession> {
  return apiRequest<AuthSession>('/auth/login', {
    method: 'POST',
    body,
    auth: false,
  });
}

/** 가입 (POST /auth/signup). 가입하면 바로 로그인 상태가 되고 응답은 로그인과 같다 */
export function requestSignup(
  body: ApiRequestBody<'/auth/signup', 'post'>,
): Promise<ApiResponse<'/auth/signup', 'post'>> {
  return apiRequest<ApiResponse<'/auth/signup', 'post'>>('/auth/signup', {
    method: 'POST',
    body,
    auth: false,
  });
}

/** 내 정보 (GET /me) */
export function fetchMe(signal?: AbortSignal): Promise<SessionUser> {
  return apiRequest<SessionUser>('/me', { signal });
}

/** 내 정보 고치기 (PATCH /me). 보낸 항목만 바꾸고 null이면 비운다. 응답은 GET /me와 같다 */
export function updateMe(
  body: ApiRequestBody<'/me', 'patch'>,
): Promise<ApiResponse<'/me', 'patch'>> {
  return apiRequest<ApiResponse<'/me', 'patch'>>('/me', {
    method: 'PATCH',
    body,
  });
}

/**
 * 탈퇴 (DELETE /me). 지금 비밀번호를 다시 확인한다. 성공하면 서버가 토큰을 모두 폐기하고 refresh 쿠키를 지운다.
 * 비밀번호가 틀리면 401 INVALID_CREDENTIALS라 토큰 갱신 대상이 아니다
 */
export function withdrawAccount(
  body: ApiRequestBody<'/me', 'delete'>,
): Promise<ApiResponse<'/me', 'delete'>> {
  return apiRequest<ApiResponse<'/me', 'delete'>>('/me', {
    method: 'DELETE',
    body,
  });
}

/**
 * 비회원으로 만든 그 견적(과 같은 파일을 쓰는 견적 묶음)을 방금 로그인한 계정으로 옮긴다 (POST /guest-session/claim).
 * 로그인 토큰과 비회원 쿠키를 같이 보낸다. 옮긴 견적 번호들을 돌려준다
 */
export function claimGuestQuote(
  quoteNo: string,
): Promise<ApiResponse<'/guest-session/claim', 'post'>> {
  return apiRequest<ApiResponse<'/guest-session/claim', 'post'>>(
    '/guest-session/claim',
    { method: 'POST', body: { quoteNo } },
  );
}

/** 로그인 묶음 폐기·refresh 쿠키 삭제 (POST /auth/logout). 쿠키로 인증하므로 토큰은 붙이지 않는다 */
export function requestLogout(): Promise<void> {
  return apiRequest<ApiResponse<'/auth/logout', 'post'>>('/auth/logout', {
    method: 'POST',
    auth: false,
  });
}
