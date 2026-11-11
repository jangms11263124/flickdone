// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signOut, useSessionStore } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import { CustomerHeader } from './customer-header';

const nav = vi.hoisted(() => ({ pathname: '/orders' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('@/features/auth/stores/session-store', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/auth/stores/session-store')
  >()),
  signOut: vi.fn(),
}));
// 만들던 견적 링크는 이 시험과 상관없어 부르지 않는다
vi.mock('@/features/quotes/hooks/use-latest-draft-quote', () => ({
  useLatestDraftQuote: () => null,
}));

// 샘플 사용자 (GET /me 응답 모양)
const customer: SessionUser = {
  publicId: 'usr_1',
  email: 'customer@example.com',
  role: 'CUSTOMER',
  name: null,
  phone: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  nav.pathname = '/orders';
});

const logoutButton = () => screen.getByRole('button', { name: '로그아웃' });

async function clickLogout() {
  await act(async () => {
    fireEvent.click(logoutButton());
  });
}

describe('CustomerHeader 로그아웃 실패', () => {
  it('같은 일을 하는 버튼 없이 위의 로그아웃을 가리키고, 포커스를 로그아웃으로 돌린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);

    await clickLogout();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      '로그아웃하지 못했어요. 위의 로그아웃을 다시 눌러주세요.',
    );
    // 바로 위 '로그아웃'과 같은 일을 하는 다시 시도는 두지 않는다 (docs/ui-rules.md 2.3)
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(alert.querySelector('svg')).toBeNull();
    // 처리 중에 꺼졌던 버튼으로 포커스가 돌아와 키보드로 바로 다시 누를 수 있다
    expect(document.activeElement).toBe(logoutButton());
  });

  it('또 실패하면 안내를 새로 그려 다시 알린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);

    await clickLogout();
    const first = screen.getByRole('alert');
    await clickLogout();

    expect(signOut).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).not.toBe(first);
  });
});

describe('CustomerHeader 계정', () => {
  it('고객은 이메일을 눌러 내 정보로 가고, 내 정보 화면에서는 지금 화면으로 알린다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    // 넓은 화면 · 휴대폰 메뉴(닫혀 있어 숨김)에 하나씩
    const links = screen.getAllByRole('link', {
      name: 'customer@example.com 내 정보',
      hidden: true,
    });
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/me',
      '/me',
    ]);
    expect(links[0].getAttribute('aria-current')).toBeNull();
    cleanup();

    nav.pathname = '/me';
    render(<CustomerHeader />);
    expect(
      screen
        .getAllByRole('link', { name: 'customer@example.com 내 정보' })[0]
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it.each(['/login', '/signup', '/password-reset'])(
    '비회원이 %s에 있으면 카드와 겹치는 로그인을 두지 않고, 휴대폰 메뉴의 빈 칸도 그리지 않는다',
    (pathname) => {
      useSessionStore.setState({ status: 'guest', user: null });
      nav.pathname = pathname;
      const { container } = render(<CustomerHeader />);

      expect(
        screen.queryAllByRole('link', { name: '로그인', hidden: true }),
      ).toHaveLength(0);
      // 휴대폰 메뉴: 주 메뉴만 남는다
      const menuId = container
        .querySelector('button[aria-controls]')
        ?.getAttribute('aria-controls');
      const menu = menuId ? document.getElementById(menuId) : null;
      expect(menu?.children).toHaveLength(1);
    },
  );

  it('비회원이 다른 화면에 있으면 로그인을 넓은 화면 · 휴대폰 메뉴에 하나씩 둔다', () => {
    useSessionStore.setState({ status: 'guest', user: null });
    nav.pathname = '/quote/new';
    render(<CustomerHeader />);

    const links = screen.getAllByRole('link', { name: '로그인', hidden: true });
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute('href')).toBe('/login');
  });

  it('운영자 · 관리자는 고객 내 정보가 없어 이메일을 글자로만 둔다', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: { ...customer, email: 'ops@example.com', role: 'OPERATOR' },
    });
    render(<CustomerHeader />);
    expect(screen.getAllByText('ops@example.com')).toHaveLength(2);
    expect(
      screen.queryAllByRole('link', { name: /내 정보/, hidden: true }),
    ).toHaveLength(0);
  });
});
