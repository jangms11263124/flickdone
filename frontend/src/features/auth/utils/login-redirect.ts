import type { AuthAudience } from '@/lib/api';
import type { UserRole } from '../types/session';

export const LOGIN_PATH = '/login';
/** 백오피스(운영자 · 관리자) 화면이 모인 주소. 고객 화면과 주소 · 로그인 창을 나눈다 */
export const BACKOFFICE_PATH = '/backoffice';
/** 백오피스 전용 로그인. 운영자 · 관리자 계정만 받는다 (고객 계정은 LOGIN_PATH) */
export const BACKOFFICE_LOGIN_PATH = `${BACKOFFICE_PATH}/login`;
/**
 * 관리자 쪽 비밀번호 재설정. 운영자 · 관리자 계정의 재설정 메일 링크는 `/backoffice/password-reset?token=…`이라
 * 요청부터 변경, 로그인까지 관리자 쪽에서 끝난다 (backend/src/auth/account-tokens.ts passwordResetLink)
 */
export const BACKOFFICE_PASSWORD_RESET_PATH = `${BACKOFFICE_PATH}/password-reset`;
/** 운영자 · 관리자의 첫 화면 (09 견적 검토 큐) */
export const BACKOFFICE_HOME_PATH = `${BACKOFFICE_PATH}/ops/reviews`;
export const SIGNUP_PATH = '/signup';
/** 비밀번호 재설정. 재설정 메일 링크는 `/password-reset?token=…` (docs/screens.md 4장 메일 링크 주소) */
export const PASSWORD_RESET_PATH = '/password-reset';
/** 비밀번호를 바꾼 뒤 로그인 화면으로 보낼 때의 reason. 로그인 화면이 바꿨다는 안내를 보인다 (login-notice) */
// 비밀번호 값이 아니라 로그인 화면 안내를 고르는 reason 코드다(S2068 오탐)
export const PASSWORD_CHANGED_REASON = 'password-changed'; // NOSONAR
/** 초대를 수락한 뒤 로그인 화면으로 보낼 때의 reason. 로그인 화면이 활성화했다는 안내를 보인다 (login-notice) */
export const INVITE_ACCEPTED_REASON = 'invite-accepted';

/**
 * 로그인 창이 받는 계정. customer는 고객 로그인(/login), backoffice는 관리자 로그인(/backoffice/login).
 * 탭의 로그인 쪽(lib/api AuthAudience)과 같은 값이다. 쪽마다 refresh 쿠키가 따로라 두 로그인을 함께 유지한다
 */
export type LoginAudience = AuthAudience;

/** 그 역할이 로그인하는 창. 고객은 고객 로그인, 운영자 · 관리자는 관리자 로그인 */
export function audienceOf(role: UserRole): LoginAudience {
  return role === 'CUSTOMER' ? 'customer' : 'backoffice';
}

/** 그 주소가 쓰는 로그인 쪽. 백오피스(/backoffice 아래)면 backoffice, 아니면 customer */
export function audienceForPath(pathname: string): LoginAudience {
  return isBackofficePath(pathname) ? 'backoffice' : 'customer';
}

export function loginPathFor(audience: LoginAudience): string {
  return audience === 'backoffice' ? BACKOFFICE_LOGIN_PATH : LOGIN_PATH;
}

/** 그 로그인 창의 비밀번호 재설정 화면 */
export function passwordResetPathFor(audience: LoginAudience): string {
  return audience === 'backoffice'
    ? BACKOFFICE_PASSWORD_RESET_PATH
    : PASSWORD_RESET_PATH;
}

/** 백오피스 주소(`/backoffice`와 그 아래)인지. `/backofficex`처럼 앞부분만 같은 주소는 아니다 */
export function isBackofficePath(path: string | null): boolean {
  return (
    path === BACKOFFICE_PATH ||
    (path?.startsWith(`${BACKOFFICE_PATH}/`) ?? false)
  );
}

/** 로그인 후 기본으로 갈 화면. 고객은 견적 시작, 운영자·관리자는 견적 검토 큐 */
export function homePathFor(role: UserRole): string {
  return role === 'CUSTOMER' ? '/quote/new' : BACKOFFICE_HOME_PATH;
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
 * 돌아올 주소가 백오피스면 관리자 로그인으로 보낸다 (`/backoffice/login?next=/backoffice/ops/orders`).
 * reason을 주면 로그인 화면 안내를 그 이유에 맞춘다 (login-notice)
 */
export function loginHref(next: string | null, reason?: LoginReason): string {
  const path = isBackofficePath(sameSitePath(next))
    ? BACKOFFICE_LOGIN_PATH
    : LOGIN_PATH;
  return withReason(withNext(path, next), reason);
}

/**
 * 비밀번호를 바꾼 뒤 갈 로그인 주소. 링크로 온 화면이라 돌아갈 주소(next)는 없다.
 * 관리자 쪽 재설정 화면에서 바꿨으면 관리자 로그인으로 보낸다
 */
export function loginAfterPasswordChangeHref(
  audience: LoginAudience = 'customer',
): string {
  return `${loginPathFor(audience)}?reason=${PASSWORD_CHANGED_REASON}`;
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
  const isAuthPage = [LOGIN_PATH, SIGNUP_PATH, BACKOFFICE_LOGIN_PATH].some(
    (path) => url.pathname === path || url.pathname.startsWith(`${path}/`),
  );
  if (url.origin !== base.origin || isAuthPage) return fallback;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // 이동할 때 이 경로가 다시 해석되므로 그때도 같은 출처여야 한다
  if (new URL(path, base).origin !== base.origin) return fallback;
  return path;
}

/**
 * 로그인한 사람이 갈 주소. 돌아갈 주소(next)가 그 역할이 쓰는 쪽(고객 화면 · 백오피스)일 때만 그리로 보내고,
 * 아니면 역할별 기본 화면으로 보낸다. 고객을 백오피스 주소로, 운영자를 고객 주소로 보내면
 * 그 화면이 다시 기본 화면으로 돌려보내 화면이 두 번 바뀐다
 */
export function signedInPath(
  next: string | null | undefined,
  role: UserRole,
  origin?: string,
): string {
  const home = homePathFor(role);
  const path = safeNextPath(next, home, origin);
  const backoffice = isBackofficePath(sameSitePath(path));
  return backoffice === (audienceOf(role) === 'backoffice') ? path : home;
}

/**
 * 초대를 수락한 뒤 갈 로그인 주소. 링크로 온 화면이라 돌아갈 주소(next)는 없다.
 * 초대는 운영자 · 관리자 계정만 받으므로 관리자 로그인으로 보낸다 (docs/api.md 9장 POST /admin/users/invite)
 */
export function loginAfterInviteAcceptHref(): string {
  return `${BACKOFFICE_LOGIN_PATH}?reason=${INVITE_ACCEPTED_REASON}`;
}
