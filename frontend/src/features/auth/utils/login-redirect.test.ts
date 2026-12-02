import { describe, expect, it } from 'vitest';
import {
  audienceOf,
  homePathFor,
  isBackofficePath,
  loginAfterInviteAcceptHref,
  loginAfterPasswordChangeHref,
  loginHref,
  loginPathFor,
  passwordResetPathFor,
  quoteNoFromNext,
  safeNextPath,
  signedInPath,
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
    '/backoffice/login',
    '/backoffice/login?next=/backoffice/ops/orders',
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

  it('돌아올 주소가 백오피스면 관리자 로그인으로 보낸다', () => {
    expect(loginHref('/backoffice/ops/orders?page=3')).toBe(
      '/backoffice/login?next=%2Fbackoffice%2Fops%2Forders%3Fpage%3D3',
    );
    expect(loginHref('/backoffice')).toBe(
      '/backoffice/login?next=%2Fbackoffice',
    );
    // 앞부분만 같은 주소 · 다른 출처는 고객 로그인 그대로
    expect(loginHref('/backoffices')).toBe('/login?next=%2Fbackoffices');
    expect(loginHref('https://evil.com/backoffice/ops')).toBe(
      '/login?next=https%3A%2F%2Fevil.com%2Fbackoffice%2Fops',
    );
  });

  it('초대를 수락한 뒤에는 관리자 로그인으로 보낸다(초대는 운영자 · 관리자 계정만)', () => {
    expect(loginAfterInviteAcceptHref()).toBe(
      '/backoffice/login?reason=invite-accepted',
    );
  });
});

describe('로그인 창 구분', () => {
  it('고객은 고객 로그인, 운영자 · 관리자는 관리자 로그인', () => {
    expect(audienceOf('CUSTOMER')).toBe('customer');
    expect(audienceOf('OPERATOR')).toBe('backoffice');
    expect(audienceOf('ADMIN')).toBe('backoffice');
    expect(loginPathFor('customer')).toBe('/login');
    expect(loginPathFor('backoffice')).toBe('/backoffice/login');
  });

  it('비밀번호 재설정도 로그인 창마다 자기 쪽 화면을 쓰고, 바꾼 뒤 그 로그인 창으로 돌아간다', () => {
    expect(passwordResetPathFor('customer')).toBe('/password-reset');
    expect(passwordResetPathFor('backoffice')).toBe(
      '/backoffice/password-reset',
    );
    expect(loginAfterPasswordChangeHref()).toBe(
      '/login?reason=password-changed',
    );
    expect(loginAfterPasswordChangeHref('backoffice')).toBe(
      '/backoffice/login?reason=password-changed',
    );
  });

  it.each(['/backoffice', '/backoffice/login', '/backoffice/ops/reviews'])(
    '%j는 백오피스 주소',
    (path) => {
      expect(isBackofficePath(path)).toBe(true);
    },
  );

  it.each([null, '', '/', '/backoffices', '/orders', '/ops/reviews'])(
    '%j는 백오피스 주소가 아니다',
    (path) => {
      expect(isBackofficePath(path)).toBe(false);
    },
  );
});

describe('signedInPath', () => {
  const go = (next: string | null, role: Parameters<typeof signedInPath>[1]) =>
    signedInPath(next, role, ORIGIN);

  it('돌아갈 주소가 그 역할이 쓰는 쪽이면 그리로 보낸다', () => {
    expect(go('/orders?page=2', 'CUSTOMER')).toBe('/orders?page=2');
    expect(go('/backoffice/ops/orders?page=3', 'OPERATOR')).toBe(
      '/backoffice/ops/orders?page=3',
    );
    expect(go('/backoffice/admin/users', 'ADMIN')).toBe(
      '/backoffice/admin/users',
    );
  });

  it('돌아갈 주소가 다른 쪽이면 역할별 기본 화면으로 보낸다', () => {
    expect(go('/backoffice/ops/orders', 'CUSTOMER')).toBe('/quote/new');
    expect(go('/orders', 'OPERATOR')).toBe('/backoffice/ops/reviews');
    expect(go('/quote/new', 'ADMIN')).toBe('/backoffice/ops/reviews');
  });

  it('돌아갈 주소가 없거나 쓸 수 없으면 역할별 기본 화면', () => {
    expect(go(null, 'CUSTOMER')).toBe('/quote/new');
    expect(go(null, 'ADMIN')).toBe('/backoffice/ops/reviews');
    expect(go('//evil.com/backoffice/ops', 'ADMIN')).toBe(
      '/backoffice/ops/reviews',
    );
    expect(go('/backoffice/login', 'OPERATOR')).toBe('/backoffice/ops/reviews');
  });
});

describe('homePathFor', () => {
  it('고객은 견적 시작, 운영자·관리자는 검토 큐', () => {
    expect(homePathFor('CUSTOMER')).toBe('/quote/new');
    expect(homePathFor('OPERATOR')).toBe('/backoffice/ops/reviews');
    expect(homePathFor('ADMIN')).toBe('/backoffice/ops/reviews');
  });
});
