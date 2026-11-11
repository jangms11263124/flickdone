import { describe, expect, it } from 'vitest';
import {
  homePathFor,
  loginHref,
  quoteNoFromNext,
  safeNextPath,
  signupHref,
} from './login-redirect';

describe('quoteNoFromNext', () => {
  it.each([
    ['/quotes/Q-261029-0001', 'Q-261029-0001'],
    ['/quotes/Q-261029-0001/edit', 'Q-261029-0001'],
    ['/quotes/Q-261029-0001/order?x=1', 'Q-261029-0001'],
    ['/quotes/Q%2F1/order', 'Q/1'],
  ])('견적 화면(%j)이면 그 견적 번호', (next, quoteNo) => {
    expect(quoteNoFromNext(next)).toBe(quoteNo);
  });

  it.each([
    null,
    '',
    '/quotes',
    '/quote/new',
    '/orders/ORD-1',
    '/quotes/Q-1/x',
    // 다른 출처면 이동은 fallback으로 가므로 가져오지도 않는다
    'https://evil.com/quotes/Q-1',
    '//evil.com/quotes/Q-1',
  ])('견적 화면이 아니면(%j) null', (next) => {
    expect(quoteNoFromNext(next)).toBeNull();
  });
});

const ORIGIN = 'https://flickdone.co.kr';
const FALLBACK = '/quote/new';
const check = (next: string | null | undefined) =>
  safeNextPath(next, FALLBACK, ORIGIN);

describe('safeNextPath', () => {
  it.each([
    ['/orders', '/orders'],
    [
      '/orders/ORD-261021-0001?tab=items#history',
      '/orders/ORD-261021-0001?tab=items#history',
    ],
    ['https://flickdone.co.kr/quotes', '/quotes'],
    ['/quotes/../orders', '/orders'],
  ])('우리 사이트 경로 %j는 그대로 쓴다', (next, expected) => {
    expect(check(next)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    'https://evil.com',
    '//evil.com',
    String.raw`/\evil.com`,
    String.raw`\\evil.com`,
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '\t//evil.com',
    // 점 구간을 정리하면 경로가 //evil.com이 된다
    '/.//evil.com',
    '/a/..//evil.com',
    '/%2e%2e//evil.com',
    '/.%2e//evil.com',
    'javascript:alert(1)',
    'http://flickdone.co.kr/orders',
    '/login',
    '/login?next=/orders',
    '/signup',
  ])('외부·로그인·가입 주소 %j는 fallback으로 보낸다', (next) => {
    expect(check(next)).toBe(FALLBACK);
  });

  it('공격 링크 /login?next=%2F%09%2Fevil.com 을 디코딩한 값도 막는다', () => {
    const next = new URLSearchParams('next=%2F%09%2Fevil.com').get('next');
    expect(next).toBe('/\t/evil.com');
    expect(check(next)).toBe(FALLBACK);
  });
});

describe('loginHref · signupHref', () => {
  it('돌아올 주소를 인코딩해 붙인다', () => {
    expect(loginHref('/orders?page=2')).toBe(
      '/login?next=%2Forders%3Fpage%3D2',
    );
    expect(signupHref('/quote/new')).toBe('/signup?next=%2Fquote%2Fnew');
  });

  it('로그인 이유를 주면 뒤에 붙인다', () => {
    expect(loginHref('/quotes/Q-1/edit', 'review')).toBe(
      '/login?next=%2Fquotes%2FQ-1%2Fedit&reason=review',
    );
    expect(loginHref(null, 'review')).toBe('/login?reason=review');
    expect(loginHref('/quotes/Q-1', 'view')).toBe(
      '/login?next=%2Fquotes%2FQ-1&reason=view',
    );
    expect(signupHref('/quotes/Q-1/edit', 'review')).toBe(
      '/signup?next=%2Fquotes%2FQ-1%2Fedit&reason=review',
    );
  });

  it('돌아올 주소가 없으면 화면 주소만', () => {
    expect(loginHref(null)).toBe('/login');
    expect(signupHref('')).toBe('/signup');
  });
});

describe('homePathFor', () => {
  it('고객은 견적 시작, 운영자·관리자는 검토 큐', () => {
    expect(homePathFor('CUSTOMER')).toBe('/quote/new');
    expect(homePathFor('OPERATOR')).toBe('/ops/reviews');
    expect(homePathFor('ADMIN')).toBe('/ops/reviews');
  });
});
