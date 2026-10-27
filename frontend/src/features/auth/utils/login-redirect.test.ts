import { describe, expect, it } from 'vitest';
import {
  homePathFor,
  loginHref,
  safeNextPath,
  signupHref,
} from './login-redirect';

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
