export const LOGIN_PATH = '/login';

/** 로그인 후 돌아올 주소를 붙인 로그인 주소 (`/login?next=/orders`) */
export function loginHref(next: string): string {
  return `${LOGIN_PATH}?next=${encodeURIComponent(next)}`;
}

/**
 * 로그인 후 이동할 주소. 우리 사이트 안의 경로만 허용하고(외부 주소로 보내는 오픈 리다이렉트 방지),
 * 아니면 fallback으로 보낸다.
 */
export function safeNextPath(
  next: string | null | undefined,
  fallback: string,
): string {
  if (
    !next ||
    !next.startsWith('/') ||
    next.startsWith('//') ||
    next.startsWith('/\\') ||
    next.startsWith(LOGIN_PATH)
  ) {
    return fallback;
  }
  return next;
}
