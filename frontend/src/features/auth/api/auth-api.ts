import { apiRequest } from '@/lib/api';
import { readBody, send } from '@/lib/api/http';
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

/**
 * 비밀번호 재설정 메일 요청 (POST /auth/password-reset `{ email }`).
 * 이메일이 있든 없든 서버는 같은 202를 주므로 화면도 같은 안내를 보인다 (docs/api.md 2장)
 */
export function requestPasswordResetMail(email: string): Promise<void> {
  return postPasswordReset({ email });
}

/** 메일 링크의 token으로 비밀번호를 바꾼다 (POST /auth/password-reset `{ token, password }`, 204). 로그인은 따로 한다 */
export function resetPassword(
  body: Extract<PasswordResetBody, { token: string }>,
): Promise<void> {
  return postPasswordReset(body);
}

/** 한 경로가 본문 모양으로 두 동작을 나눈다: `{ email }` 메일 요청 · `{ token, password }` 변경 */
type PasswordResetBody = ApiRequestBody<'/auth/password-reset', 'post'>;

/**
 * 성공이 본문 없는 202(메일 요청)라 JSON을 읽는 apiRequest 대신 직접 보낸다 (shared/types/api.ts UnsupportedResponse).
 * 공개 API라 토큰을 붙이지 않고, CSRF 헤더(X-Requested-With)는 send가 붙인다
 */
async function postPasswordReset(body: PasswordResetBody): Promise<void> {
  const response = await send('/auth/password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  // 실패 응답이면 에러 형식으로 ApiError를 던진다
  await readBody<never>(response);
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

/**
 * 초대 메일 링크의 token으로 비밀번호를 정하고 계정을 활성화한다 (POST /auth/accept-invite `{ token, password }`, 204).
 * 공개 API라 토큰을 붙이지 않는다. 로그인은 따로 한다 (docs/api.md 2장)
 */
export function acceptInvite(
  body: ApiRequestBody<'/auth/accept-invite', 'post'>,
): Promise<void> {
  return apiRequest<ApiResponse<'/auth/accept-invite', 'post'>>(
    '/auth/accept-invite',
    { method: 'POST', body, auth: false },
  );
}
