import {
  LOGIN_PATH,
  PASSWORD_RESET_PATH,
  SIGNUP_PATH,
  loginHref,
  quoteNoFromNext,
} from '@/features/auth/utils/login-redirect';

/**
 * 로그인 · 가입 · 비밀번호 찾기(재설정 포함) 화면인지. 카드가 그 화면의 할 일이라
 * 헤더 '로그인'을 두지 않는다(카드 제목 · 카드 안 로그인 링크와 겹친다, docs/ui-rules.md 3.16)
 */
export function isAuthFormPage(pathname: string): boolean {
  return [LOGIN_PATH, SIGNUP_PATH, PASSWORD_RESET_PATH].includes(pathname);
}

/** 고객 헤더 주 메뉴 (와이어프레임 v1.0 고객 헤더, docs/screens.md 2장) */
export const CUSTOMER_NAV = [
  { key: 'quote', label: '견적 받기', href: '/quote/new' },
  { key: 'history', label: '내 주문 · 견적', href: '/orders' },
] as const;

export type CustomerNavItem = (typeof CUSTOMER_NAV)[number];

/** 내 정보 · 탈퇴 (docs/screens.md 3장). 헤더의 계정(이메일)을 눌러 간다. 주 메뉴에는 두지 않는다 */
export const MY_ACCOUNT_PATH = '/me';

/**
 * 지금 주소가 속한 메뉴. 02 · 05 · 05-3 · 06(견적 만들기)은 견적 받기, 07 · 08(주문 · 견적 이력)은 내 주문 · 견적.
 * `/quotes`는 08 견적 탭이고 `/quotes/[quoteNo]`부터는 견적 화면이다.
 * 견적서(`/quotes/[quoteNo]`)는 화면이 상태를 보고 정한다 (navDecidedByPage)
 */
export function customerNavSection(
  pathname: string,
): CustomerNavItem['key'] | null {
  if (
    pathname === '/orders' ||
    pathname.startsWith('/orders/') ||
    pathname === '/quotes'
  ) {
    return 'history';
  }
  if (pathname.startsWith('/quote/') || pathname.startsWith('/quotes/')) {
    return 'quote';
  }
  return null;
}

/**
 * 주소만으로 메뉴를 정할 수 없는 화면인지. 견적서는 같은 주소여도 검토 중 · 반려 · 주문한 견적이면
 * 견적 흐름 밖이라 내 주문 · 견적이고, 그 밖은 견적 받기다. 상태를 불러와야 알 수 있다 (nav-section-store)
 */
export function navDecidedByPage(pathname: string): boolean {
  return /^\/quotes\/[^/]+$/.test(pathname);
}

/**
 * 메뉴의 aria-current. 메뉴 주소 그 화면이면 page, 그 메뉴에 속한 다른 화면이면 true.
 * section은 지금 강조할 메뉴(헤더는 useCurrentNavSection으로 정한다)
 */
export function navAriaCurrent(
  item: CustomerNavItem,
  pathname: string,
  section: CustomerNavItem['key'] | null = customerNavSection(pathname),
): 'page' | 'true' | undefined {
  if (pathname === item.href) return 'page';
  return section === item.key ? 'true' : undefined;
}

/**
 * 헤더 "로그인"의 주소. 비회원이 보던 견적 화면(02 제작 조건 · 05 견적서)이면 돌아갈 주소로 붙여서,
 * 로그인 직후 그 견적을 계정으로 가져오고 같은 화면으로 돌아오게 한다 (session-store startSession)
 */
export function headerLoginHref(pathname: string): string {
  return quoteNoFromNext(pathname) ? loginHref(pathname) : LOGIN_PATH;
}

/**
 * 02 모델 준비 · 제작 조건 화면인지. 헤더의 "만들던 견적"은 이 밖에서만 보인다
 * (와이어프레임 00 버튼별 연결: 만들던 견적이 있을 때, 02 밖에서)
 */
export function isQuoteEditing(pathname: string): boolean {
  return pathname === '/quote/new' || /^\/quotes\/[^/]+\/edit$/.test(pathname);
}
