import { describe, expect, it } from 'vitest';
import { loginNotice } from './login-notice';

describe('loginNotice', () => {
  it('비밀번호 재설정을 마치고 오면 새 비밀번호로 로그인 안내', () => {
    expect(loginNotice(null, 'password-changed')).toBe(
      '비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.',
    );
    // 돌아갈 곳이 주문 정보여도 비밀번호를 바꿨다는 안내가 먼저다
    expect(loginNotice('/quotes/Q-1/order', 'password-changed')).toBe(
      '비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.',
    );
  });

  it('초대를 수락하고 오면 활성화했다고 알리고 로그인 안내', () => {
    expect(loginNotice(null, 'invite-accepted')).toBe(
      '계정을 활성화했어요. 설정한 비밀번호로 로그인해주세요.',
    );
  });

  it('견적 받기 결과가 운영자 검토 대상(reason=review)이면 만들던 견적이 이어진다고 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001/edit', 'review')).toBe(
      '로그인하면 만들던 견적을 그대로 이어서 받을 수 있어요.',
    );
  });

  it('비회원 세션에 없는 견적(reason=view)이면 견적 보기 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001', 'view')).toBe(
      '견적을 보려면 로그인이 필요해요.',
    );
    expect(loginNotice('/quotes/Q-261027-0001/edit', 'view')).toBe(
      '견적을 보려면 로그인이 필요해요.',
    );
  });

  it('견적 화면이 아닌 주소에 붙은 이유는 쓰지 않는다', () => {
    expect(loginNotice('/orders', 'view')).toBe(
      '내 주문 · 견적을 보려면 로그인이 필요해요.',
    );
    expect(loginNotice('/', 'review')).toBeNull();
  });

  it.each([
    ['/quotes/Q-261027-0001', null],
    ['/quotes/Q-261027-0001/edit', null],
    ['/quotes/Q-261027-0001/edit', 'unknown'],
  ])(
    '비회원도 보는 견적 화면(%j)에서 이유 없이 왔으면(헤더 로그인) 안내하지 않는다',
    (next, reason) => {
      expect(loginNotice(next, reason)).toBeNull();
    },
  );

  it('주문 정보에서 왔으면 그 견적으로 바로 주문할 수 있다고 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001/order')).toBe(
      '로그인하면 이 견적으로 바로 주문할 수 있어요.',
    );
  });

  it('가입 화면은 만들던 견적에서 온 경우에만 같은 안내를 가입 말로 보인다', () => {
    expect(loginNotice('/quotes/Q-261027-0001/order', null, 'signup')).toBe(
      '가입하면 이 견적으로 바로 주문할 수 있어요.',
    );
    expect(loginNotice('/quotes/Q-261027-0001/edit', 'review', 'signup')).toBe(
      '가입하면 만들던 견적을 그대로 이어서 받을 수 있어요.',
    );
    expect(loginNotice('/quotes/Q-261027-0001', 'view', 'signup')).toBeNull();
    expect(loginNotice('/orders', null, 'signup')).toBeNull();
    expect(loginNotice(null, 'password-changed', 'signup')).toBeNull();
  });

  it.each([
    ['/quotes/Q-261027-0001/order?step=2', '로그인하면 이 견적으로'],
    ['/quotes', '내 주문 · 견적을 보려면'],
    ['/orders/ORD-261027-0001', '내 주문 · 견적을 보려면'],
  ])('%j → %j로 시작하는 안내', (next, start) => {
    expect(loginNotice(next)).toMatch(new RegExp(`^${start}`));
  });

  it.each([null, '', 'https://evil.com/quote/new', '//evil.com/quote/new'])(
    '돌아갈 곳이 없거나 다른 사이트(%j)면 안내하지 않는다',
    (next) => {
      expect(loginNotice(next)).toBeNull();
    },
  );

  // 백오피스 주소는 관리자 로그인으로 가고, 그 카드가 어느 계정으로 로그인하는지 알린다
  it.each([
    '/',
    '/signup',
    '/quote/new',
    '/orders-archive',
    '/administrator',
    '/backoffice/ops/reviews',
    '/backoffice/admin/masters',
  ])('로그인이 필요한 화면이 아니면(%j) 안내하지 않는다', (next) => {
    expect(loginNotice(next)).toBeNull();
  });
});
