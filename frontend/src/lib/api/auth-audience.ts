/**
 * 이 탭이 어느 쪽 로그인을 쓰는지. customer는 고객 화면(고객 로그인 /login), backoffice는 백오피스(관리자 로그인 /backoffice/login).
 * 백엔드가 쪽마다 refresh 쿠키를 따로 두어(고객 refresh_token · 운영자 · 관리자 refresh_token_staff) 한 브라우저에서
 * 관리자 창과 고객 창이 각자 로그인을 유지한다. 모든 요청이 이 값을 X-Auth-Audience로 보내고(http.ts),
 * 백엔드는 로그인 창 검사 · 갱신 · 로그아웃에 그쪽 쿠키를 쓴다 (docs/api.md 0장 인증).
 * 화면이 쪽을 넘어가면 세션을 그쪽 쿠키로 다시 되살린다(session-bootstrap)
 */
export type AuthAudience = 'customer' | 'backoffice';

export const AUTH_AUDIENCE_HEADER = 'X-Auth-Audience';

let audience: AuthAudience = 'customer';
const listeners = new Set<(next: AuthAudience) => void>();

export function getAuthAudience(): AuthAudience {
  return audience;
}

/** 탭의 쪽을 바꾼다. 바뀌었으면 true이고 듣는 쪽(토큰 갱신 등)에 알린다 */
export function setAuthAudience(next: AuthAudience): boolean {
  if (next === audience) return false;
  audience = next;
  listeners.forEach((listener) => listener(next));
  return true;
}

export function onAuthAudienceChange(
  listener: (next: AuthAudience) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
