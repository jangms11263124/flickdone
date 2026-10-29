// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../stores/session-store';
import { RequireAuth } from './require-auth';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const customer = {
  publicId: 'usr_1',
  email: 'test@example.com',
  role: 'CUSTOMER' as const,
  name: null,
  companyName: null,
  phone: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderAs(
  state: Parameters<typeof useSessionStore.setState>[0],
  allowGuest: boolean,
) {
  useSessionStore.setState(state);
  render(
    <RequireAuth roles={['CUSTOMER']} allowGuest={allowGuest}>
      <p>본문</p>
    </RequireAuth>,
  );
}

describe('RequireAuth', () => {
  it('비회원 허용 화면(견적 시작 · 제작 조건 · 견적서)은 비회원에게도 보인다', () => {
    renderAs({ status: 'guest', user: null }, true);
    expect(screen.getByText('본문')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('로그인 필요 화면(주문 확정 · 내 견적)은 비회원을 로그인으로 보낸다', () => {
    renderAs({ status: 'guest', user: null }, false);
    expect(screen.queryByText('본문')).toBeNull();
    expect(router.replace).toHaveBeenCalledWith(
      expect.stringMatching(/^\/login\?next=/),
    );
  });

  it('비회원 허용 화면이어도 운영자는 자기 기본 화면으로 보낸다', () => {
    renderAs(
      { status: 'authenticated', user: { ...customer, role: 'OPERATOR' } },
      true,
    );
    expect(screen.queryByText('본문')).toBeNull();
    expect(router.replace).toHaveBeenCalledWith('/ops/reviews');
  });

  it('로그인 상태를 되살리는 중에는 아무것도 그리지 않는다', () => {
    renderAs({ status: 'loading', user: null }, true);
    expect(screen.queryByText('본문')).toBeNull();
  });
});
