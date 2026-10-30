// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { QuoteLoadError } from './quote-load-error';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/quotes/Q-1/edit',
}));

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
  notFound: boolean,
) {
  useSessionStore.setState(state);
  render(
    <QuoteLoadError
      message="견적을 찾을 수 없어요. 주소를 확인해주세요."
      notFound={notFound}
      onRetry={() => {}}
    />,
  );
}

describe('QuoteLoadError', () => {
  it('비회원이 못 찾은 견적은 로그인으로 바로 보낸다(이유: 견적 보기)', () => {
    renderAs({ status: 'guest', user: null }, true);
    expect(router.replace).toHaveBeenCalledWith(
      '/login?next=%2Fquotes%2FQ-1%2Fedit&reason=view',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('회원이 못 찾은 견적은 안내와 내 견적 보기', () => {
    renderAs({ status: 'authenticated', user: customer }, true);
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: '내 견적 보기' })).toBeTruthy();
  });

  it('비회원이어도 서버 · 연결 오류면 다시 시도', () => {
    renderAs({ status: 'guest', user: null }, false);
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});
