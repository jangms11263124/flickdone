import type { UserRole } from '../types/session';

export const LOGIN_PATH = '/login';
export const SIGNUP_PATH = '/signup';
/** 비밀번호 재설정. 재설정 메일 링크는 `/password-reset?token=…` (docs/screens.md 4장 메일 링크 주소) */
export const PASSWORD_RESET_PATH = '/password-reset';
/** 비밀번호를 바꾼 뒤 로그인 화면으로 보낼 때의 reason. 로그인 화면이 바꿨다는 안내를 보인다 (login-notice) */
export const PASSWORD_CHANGED_REASON = 'password-changed';
/** 초대를 수락한 뒤 로그인 화면으로 보낼 때의 reason. 로그인 화면이 활성화했다는 안내를 보인다 (login-notice) */
export const INVITE_ACCEPTED_REASON = 'invite-accepted';

/** 로그인 후 기본으로 갈 화면. 고객은 견적 시작, 운영자·관리자는 견적 검토 큐 */
export function homePathFor(role: UserRole): string {
  return role === 'CUSTOMER' ? '/quote/new' : '/ops/reviews';
}

/**
 * 주소만으로 알 수 없는 로그인 이유. 견적 화면(02 · 05)은 비회원도 보므로 주소로는 왜 로그인하는지 모른다.
 * review: 비회원이 받은 견적이 운영자 검토 대상 (docs/api.md 5장 finalize)
 * view: 비회원 세션에 없는 견적(메일 링크 · 다른 기기)이라 로그인해야 보인다
 */
export type LoginReason = 'review' | 'view';

export function isLoginReason(value: string | null): value is LoginReason {
  return value === 'review' || value === 'view';
}

/**
 * 로그인 후 돌아올 주소를 붙인 로그인 주소 (`/login?next=/orders`). next가 없으면 `/login`.
 * reason을 주면 로그인 화면 안내를 그 이유에 맞춘다 (login-notice)
 */
export function loginHref(next: string | null, reason?: LoginReason): string {
  return withReason(withNext(LOGIN_PATH, next), reason);
}

/** 비밀번호를 바꾼 뒤 갈 로그인 주소. 링크로 온 화면이라 돌아갈 주소(next)는 없다 */
export function loginAfterPasswordChangeHref(): string {
  return `${LOGIN_PATH}?reason=${PASSWORD_CHANGED_REASON}`;
}

/** 가입 주소. 로그인 화면과 오갈 때 돌아올 주소와 이유를 이어 붙인다(가입 화면도 같은 안내를 보인다, login-notice) */
export function signupHref(next: string | null, reason?: LoginReason): string {
  return withReason(withNext(SIGNUP_PATH, next), reason);
}

function withNext(path: string, next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

function withReason(href: string, reason: LoginReason | undefined): string {
  if (!reason) return href;
  return `${href}${href.includes('?') ? '&' : '?'}reason=${reason}`;
}

// 경로만 나누려고 쓰는 가상의 출처. 실제 이동 주소 검사는 safeNextPath가 한다
const SAME_SITE = 'https://same-site.invalid';

/** next가 우리 사이트 주소면 그 경로(pathname). 다른 출처 · 잘못된 주소면 null */
export function sameSitePath(next: string | null): string | null {
  if (!next) return null;
  try {
    const url = new URL(next, SAME_SITE);
    return url.origin === SAME_SITE ? url.pathname : null;
  } catch {
    return null;
  }
}

/**
 * 로그인 후 돌아갈 주소가 견적 화면(`/quotes/{quoteNo}`, `/edit`, `/order`)이면 그 견적 번호.
 * 비회원으로 만들던 견적 때문에 로그인했을 때 그 견적만 계정으로 가져온다(공용 PC에서 남의 견적까지 옮기지 않게)
 */
export function quoteNoFromNext(next: string | null): string | null {
  const path = sameSitePath(next);
  const match =
    path && /^\/quotes\/([^/]+)(?:\/(?:edit|order))?\/?$/.exec(path);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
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

/** 초대를 수락한 뒤 갈 로그인 주소. 링크로 온 화면이라 돌아갈 주소(next)는 없다 */
export function loginAfterInviteAcceptHref(): string {
  return `${LOGIN_PATH}?reason=${INVITE_ACCEPTED_REASON}`;
}
