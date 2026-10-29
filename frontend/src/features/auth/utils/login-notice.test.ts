import { describe, expect, it } from 'vitest';
import { loginNotice } from './login-notice';

describe('loginNotice', () => {
  it('견적 받기 결과가 운영자 검토 대상(reason=review)이면 검토 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001/edit', 'review')).toBe(
      '운영자 확인이 필요한 견적이라 로그인이 필요해요.',
    );
  });

  it('이유 없이 제작 조건에서 왔으면(못 찾은 견적 등) 견적 보기 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001/edit')).toBe(
      '견적을 보려면 로그인이 필요해요.',
    );
    expect(loginNotice('/quotes/Q-261027-0001/edit', 'unknown')).toBe(
      '견적을 보려면 로그인이 필요해요.',
    );
  });

  it('주문 정보에서 왔으면 주문 확정 안내', () => {
    expect(loginNotice('/quotes/Q-261027-0001/order')).toBe(
      '주문을 확정하려면 로그인이 필요해요.',
    );
  });

  it.each([
    ['/quotes/Q-261027-0001', '견적을 보려면'],
    ['/quotes/Q-261027-0001/edit?step=2', '견적을 보려면'],
    ['/quotes', '내 주문 · 견적을 보려면'],
    ['/orders/ORD-261027-0001', '내 주문 · 견적을 보려면'],
    ['/ops/reviews', '운영자 계정으로'],
    ['/admin/masters', '운영자 계정으로'],
  ])('%j → %j로 시작하는 안내', (next, start) => {
    expect(loginNotice(next)).toMatch(new RegExp(`^${start}`));
  });

  it.each([null, '', 'https://evil.com/quote/new', '//evil.com/quote/new'])(
    '돌아갈 곳이 없거나 다른 사이트(%j)면 안내하지 않는다',
    (next) => {
      expect(loginNotice(next)).toBeNull();
    },
  );

  it.each(['/', '/signup', '/quote/new', '/orders-archive', '/administrator'])(
    '로그인이 필요한 화면이 아니면(%j) 안내하지 않는다',
    (next) => {
      expect(loginNotice(next)).toBeNull();
    },
  );
});
