import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_NAV,
  customerNavSection,
  headerLoginHref,
  isAuthFormPage,
  isQuoteEditing,
  navAriaCurrent,
  navDecidedByPage,
} from './customer-nav';

describe('headerLoginHref', () => {
  it.each([
    [
      '/quotes/Q-261029-0001/edit',
      '/login?next=%2Fquotes%2FQ-261029-0001%2Fedit',
    ],
    ['/quotes/Q-261029-0001', '/login?next=%2Fquotes%2FQ-261029-0001'],
  ])(
    '비회원이 보던 견적 화면(%s)이면 돌아갈 주소를 붙인다(로그인 직후 그 견적을 가져온다)',
    (pathname, href) => {
      expect(headerLoginHref(pathname)).toBe(href);
    },
  );

  it.each(['/quote/new', '/quotes', '/orders', '/login'])(
    '견적 화면이 아니면(%s) 로그인 주소만',
    (pathname) => {
      expect(headerLoginHref(pathname)).toBe('/login');
    },
  );
});

const [quote, history] = CUSTOMER_NAV;

describe('customerNavSection', () => {
  it.each([
    '/quote/new',
    '/quotes/Q-261020-0007/edit',
    '/quotes/Q-261020-0007',
    '/quotes/Q-261020-0007/order',
  ])('견적을 만드는 화면(%s)은 견적 받기', (pathname) => {
    expect(customerNavSection(pathname)).toBe('quote');
  });

  it.each(['/orders', '/orders/ORD-261020-0003', '/quotes'])(
    '주문 · 견적 이력 화면(%s)은 내 주문 · 견적',
    (pathname) => {
      expect(customerNavSection(pathname)).toBe('history');
    },
  );

  it.each(['/', '/login', '/signup', '/quotesx', '/ordersx'])(
    '고객 메뉴 밖(%s)은 없음',
    (pathname) => {
      expect(customerNavSection(pathname)).toBeNull();
    },
  );
});

describe('navAriaCurrent', () => {
  it('메뉴 주소 그 화면이면 page', () => {
    expect(navAriaCurrent(quote, '/quote/new')).toBe('page');
    expect(navAriaCurrent(history, '/orders')).toBe('page');
  });

  it('메뉴에 속한 다른 화면이면 true', () => {
    expect(navAriaCurrent(quote, '/quotes/Q-261020-0007/edit')).toBe('true');
    expect(navAriaCurrent(history, '/quotes')).toBe('true');
  });

  it('다른 메뉴의 화면이면 붙이지 않는다', () => {
    expect(navAriaCurrent(quote, '/orders')).toBeUndefined();
    expect(navAriaCurrent(history, '/quote/new')).toBeUndefined();
    expect(navAriaCurrent(quote, '/login')).toBeUndefined();
  });

  it('강조할 메뉴를 받으면(반려 · 주문한 견적) 주소보다 그 메뉴를 따른다', () => {
    const rejected = '/quotes/Q-261020-0008';
    expect(navAriaCurrent(quote, rejected, 'history')).toBeUndefined();
    expect(navAriaCurrent(history, rejected, 'history')).toBe('true');
    // 아직 정하지 않았으면(처음 연 견적서를 불러오는 중) 어느 메뉴도 강조하지 않는다
    expect(navAriaCurrent(quote, rejected, null)).toBeUndefined();
  });
});

describe('navDecidedByPage', () => {
  it('견적서만 화면이 상태를 보고 메뉴를 정한다', () => {
    expect(navDecidedByPage('/quotes/Q-261020-0007')).toBe(true);
    expect(navDecidedByPage('/quotes')).toBe(false);
    expect(navDecidedByPage('/quotes/Q-261020-0007/edit')).toBe(false);
    expect(navDecidedByPage('/quotes/Q-261020-0007/order')).toBe(false);
    expect(navDecidedByPage('/quote/new')).toBe(false);
  });
});

describe('isQuoteEditing', () => {
  it.each(['/quote/new', '/quotes/Q-261020-0007/edit'])(
    '02 화면(%s)이면 true',
    (pathname) => {
      expect(isQuoteEditing(pathname)).toBe(true);
    },
  );

  it.each([
    '/quotes',
    '/quotes/Q-261020-0007',
    '/quotes/Q-261020-0007/order',
    '/quotes/Q-261020-0007/edit/more',
    '/orders',
  ])('02 밖(%s)이면 false', (pathname) => {
    expect(isQuoteEditing(pathname)).toBe(false);
  });
});

describe('isAuthFormPage', () => {
  it.each([
    ['/login', true],
    ['/signup', true],
    ['/password-reset', true],
    ['/accept-invite', false],
    ['/quote/new', false],
    ['/orders', false],
  ])('%s → %s', (pathname, expected) => {
    expect(isAuthFormPage(pathname)).toBe(expected);
  });
});
