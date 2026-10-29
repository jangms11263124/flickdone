/** 고객 헤더 주 메뉴 (와이어프레임 v1.0 고객 헤더, docs/screens.md 2장) */
export const CUSTOMER_NAV = [
  { key: 'quote', label: '견적 받기', href: '/quote/new' },
  { key: 'history', label: '내 주문 · 견적', href: '/orders' },
] as const;

export type CustomerNavItem = (typeof CUSTOMER_NAV)[number];

/**
 * 지금 주소가 속한 메뉴. 02 · 05 · 05-3 · 06(견적 만들기)은 견적 받기, 07 · 08(주문 · 견적 이력)은 내 주문 · 견적.
 * `/quotes`는 08 견적 탭이고 `/quotes/[quoteNo]`부터는 견적 화면이다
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

/** 메뉴의 aria-current. 메뉴 주소 그 화면이면 page, 그 메뉴에 속한 다른 화면이면 true */
export function navAriaCurrent(
  item: CustomerNavItem,
  pathname: string,
): 'page' | 'true' | undefined {
  if (pathname === item.href) return 'page';
  return customerNavSection(pathname) === item.key ? 'true' : undefined;
}

/**
 * 02 파일 올리기 · 제작 조건 화면인지. 헤더의 "만들던 견적"은 이 밖에서만 보인다
 * (와이어프레임 00 버튼별 연결: 만들던 견적이 있을 때, 02 밖에서)
 */
export function isQuoteEditing(pathname: string): boolean {
  return pathname === '/quote/new' || /^\/quotes\/[^/]+\/edit$/.test(pathname);
}
