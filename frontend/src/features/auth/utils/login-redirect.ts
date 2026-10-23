import type { UserRole } from '../types/session';

export const LOGIN_PATH = '/login';

/** 로그인 후 기본으로 갈 화면. 고객은 견적 시작, 운영자·관리자는 견적 검토 큐 */
export function homePathFor(role: UserRole): string {
  return role === 'CUSTOMER' ? '/quote/new' : '/ops/reviews';
}

/** 로그인 후 돌아올 주소를 붙인 로그인 주소 (`/login?next=/orders`) */
export function loginHref(next: string): string {
  return `${LOGIN_PATH}?next=${encodeURIComponent(next)}`;
}

/**
 * 로그인 후 이동할 주소. 우리 사이트(같은 출처)의 경로만 허용하고, 아니면 fallback으로 보낸다(오픈 리다이렉트 방지).
 * 브라우저는 URL을 해석할 때 탭·줄바꿈을 지우고 `\`를 `/`로 읽어서 `/\t/evil.com`이 `//evil.com`이 된다.
 * 문자열 검사로는 이런 우회를 다 막을 수 없어, 브라우저와 같은 URL 파서로 해석한 뒤 출처를 비교한다.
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
  const isLogin =
    url.pathname === LOGIN_PATH || url.pathname.startsWith(`${LOGIN_PATH}/`);
  if (url.origin !== base.origin || isLogin) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
