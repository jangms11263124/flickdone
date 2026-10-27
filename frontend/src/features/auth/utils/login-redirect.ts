import type { UserRole } from '../types/session';

export const LOGIN_PATH = '/login';
export const SIGNUP_PATH = '/signup';

/** 로그인 후 기본으로 갈 화면. 고객은 견적 시작, 운영자·관리자는 견적 검토 큐 */
export function homePathFor(role: UserRole): string {
  return role === 'CUSTOMER' ? '/quote/new' : '/ops/reviews';
}

/** 로그인 후 돌아올 주소를 붙인 로그인 주소 (`/login?next=/orders`). next가 없으면 `/login` */
export function loginHref(next: string | null): string {
  return withNext(LOGIN_PATH, next);
}

/** 가입 주소. 로그인 화면과 오갈 때 돌아올 주소를 이어 붙인다 */
export function signupHref(next: string | null): string {
  return withNext(SIGNUP_PATH, next);
}

function withNext(path: string, next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

/**
 * 로그인 후 이동할 주소. 우리 사이트(같은 출처)의 경로만 허용하고, 아니면 fallback으로 보낸다(오픈 리다이렉트 방지).
 * 로그인·가입 화면으로 되돌아가는 주소도 fallback으로 보낸다.
 * 브라우저는 URL을 해석할 때 탭·줄바꿈을 지우고 `\`를 `/`로 읽어서 `/\t/evil.com`이 `//evil.com`이 된다.
 * 문자열 검사로는 이런 우회를 다 막을 수 없어, 브라우저와 같은 URL 파서로 해석한 뒤 출처를 비교한다.
 * 해석하며 점 구간을 정리하면 `/.//evil.com`의 경로가 `//evil.com`이 되므로, 돌려줄 경로도 다시 해석해 비교한다.
 */
export function safeNextPath(
  next: string | null | undefined,
  fallback: string,
  origin: string = globalThis.location.origin,
): string {
  if (!next) return fallback;
  const base = new URL(origin);
  let url: URL;
  try {
    url = new URL(next, base);
  } catch {
    return fallback;
  }
  const isAuthPage = [LOGIN_PATH, SIGNUP_PATH].some(
    (path) => url.pathname === path || url.pathname.startsWith(`${path}/`),
  );
  if (url.origin !== base.origin || isAuthPage) return fallback;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // 이동할 때 이 경로가 다시 해석되므로 그때도 같은 출처여야 한다
  if (new URL(path, base).origin !== base.origin) return fallback;
  return path;
}
