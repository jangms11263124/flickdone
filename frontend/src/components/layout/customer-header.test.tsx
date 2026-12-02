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

const accountButton = () => screen.getByRole('button', { name: '내 계정' });
const openAccountMenu = () => fireEvent.click(accountButton());
const expanded = () => accountButton().getAttribute('aria-expanded');
const logoutButton = () => screen.getByRole('button', { name: '로그아웃' });

async function clickLogout() {
  await act(async () => {
    fireEvent.click(logoutButton());
  });
}

describe('CustomerHeader 로그아웃 실패', () => {
  it('같은 일을 하는 버튼 없이 내 계정의 로그아웃을 가리키고, 메뉴를 연 채 포커스를 로그아웃으로 돌린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    openAccountMenu();

    await clickLogout();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      '로그아웃하지 못했어요. 내 계정에서 로그아웃을 다시 눌러주세요.',
    );
    // 바로 위 '로그아웃'과 같은 일을 하는 다시 시도는 두지 않는다 (docs/ui-rules.md 2.3)
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(alert.querySelector('svg')).toBeNull();
    expect(expanded()).toBe('true');
    // 처리 중에 꺼졌던 버튼으로 포커스가 돌아와 키보드로 바로 다시 누를 수 있다
    expect(document.activeElement).toBe(logoutButton());
  });

  it('또 실패하면 안내를 새로 그려 다시 알린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    openAccountMenu();

    await clickLogout();
    const first = screen.getByRole('alert');
    await clickLogout();

    expect(signOut).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).not.toBe(first);
  });
});

describe('CustomerHeader 계정 메뉴', () => {
  it('이름이 있으면 내 계정 대신 사용자 이름을 보이고, 화면 읽기 프로그램에는 님 계정으로 읽힌다 (4차 QA 20번)', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: { ...customer, name: '  인치형 ' },
    });
    render(<CustomerHeader />);

    const button = screen.getByRole('button', { name: '인치형 님 계정' });
    expect(button.textContent).toContain('인치형');
    expect(screen.queryByRole('button', { name: '내 계정' })).toBeNull();
    // 이메일은 머리글에 늘 보이지 않는다 (docs/ui-rules.md 3.20)
    expect(button.textContent).not.toContain('customer@example.com');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('이름이 비어 있으면 내 계정으로 둔다', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: { ...customer, name: '   ' },
    });
    render(<CustomerHeader />);

    expect(screen.getByRole('button', { name: '내 계정' })).toBeTruthy();
  });

  it('머리글에는 이메일 · 주 메뉴 대신 내 계정 하나만 두고, 누르면 펼친다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);

    expect(expanded()).toBe('false');
    // 닫혀 있으면 메뉴 링크는 숨김 안에만 하나씩 있다
    expect(screen.queryByRole('link', { name: '견적 받기' })).toBeNull();
    expect(
      screen.getAllByRole('link', { name: '견적 받기', hidden: true }),
    ).toHaveLength(1);

    openAccountMenu();
    expect(expanded()).toBe('true');
    const menu = document.getElementById(
      accountButton().getAttribute('aria-controls') ?? '',
    );
    expect(menu?.hidden).toBe(false);
    expect(screen.getByText('customer@example.com')).toBeTruthy();
    // 메뉴 안: 새로 시작 → 지난 것, 선 아래 내 정보 · 로그아웃. 만들던 견적은 두지 않는다 (2차 QA 23)
    expect(
      [...(menu?.querySelectorAll('a, button') ?? [])].map(
        (el) => el.textContent,
      ),
    ).toEqual(['견적 받기', '내 주문 · 견적', '내 정보', '로그아웃']);
    expect(
      screen
        .getByRole('link', { name: '내 주문 · 견적' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(logoutButton()).toBeTruthy();
  });

  it('내 정보 화면이면 메뉴의 내 정보를 지금 화면으로 알린다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    nav.pathname = '/me';
    render(<CustomerHeader />);
    openAccountMenu();

    const me = screen.getByRole('link', { name: '내 정보' });
    expect(me.getAttribute('href')).toBe('/me');
    expect(me.getAttribute('aria-current')).toBe('page');
  });

  it('Esc를 누르면 닫고 내 계정으로 포커스를 돌려준다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    openAccountMenu();
    const quote = screen.getByRole('link', { name: '견적 받기' });
    quote.focus();

    fireEvent.keyDown(quote, { key: 'Escape' });

    expect(expanded()).toBe('false');
    expect(document.activeElement).toBe(accountButton());
  });

  it('머리글 바깥을 누르거나 Tab으로 본문에 가면 닫는다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    const outside = document.createElement('button');
    document.body.append(outside);
    render(<CustomerHeader />);

    openAccountMenu();
    fireEvent.pointerDown(outside);
    expect(expanded()).toBe('false');

    openAccountMenu();
    const quote = screen.getByRole('link', { name: '견적 받기' });
    // 메뉴 안에서 움직이는 동안은 열어 둔다
    fireEvent.blur(accountButton(), { relatedTarget: quote });
    expect(expanded()).toBe('true');
    fireEvent.blur(quote, { relatedTarget: outside });
    expect(expanded()).toBe('false');
    outside.remove();
  });

  it('로그인 상태가 바뀌면(세션 만료 등) 열린 메뉴를 닫는다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    openAccountMenu();

    act(() => useSessionStore.setState({ status: 'guest', user: null }));
    act(() =>
      useSessionStore.setState({ status: 'authenticated', user: customer }),
    );

    expect(expanded()).toBe('false');
  });

  it('메뉴 안 링크를 누르면 닫는다', () => {
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);
    openAccountMenu();

    fireEvent.click(screen.getByRole('link', { name: '내 주문 · 견적' }));

    expect(expanded()).toBe('false');
  });

  it.each(['/login', '/signup', '/password-reset'])(
    '비회원이 %s에 있으면 카드와 겹치는 로그인을 두지 않는다',
    (pathname) => {
      useSessionStore.setState({ status: 'guest', user: null });
      nav.pathname = pathname;
      render(<CustomerHeader />);

      expect(
        screen.queryAllByRole('link', { name: '로그인', hidden: true }),
      ).toHaveLength(0);
    },
  );

  it('비회원은 로그인 하나만 두고 주 메뉴 · 메뉴 버튼 · 내 계정은 없다 (S15P31D110-370)', () => {
    useSessionStore.setState({ status: 'guest', user: null });
    nav.pathname = '/quote/new';
    render(<CustomerHeader />);

    const links = screen.getAllByRole('link', { name: '로그인', hidden: true });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/login');
    expect(
      screen.queryAllByRole('link', { name: '견적 받기', hidden: true }),
    ).toHaveLength(0);
    expect(
      screen.queryAllByRole('link', { name: '내 주문 · 견적', hidden: true }),
    ).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '메뉴 열기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '내 계정' })).toBeNull();
  });

  it('운영자 · 관리자는 고객 내 정보가 없어 계정 칸에 로그아웃만 둔다', () => {
    useSessionStore.setState({
      status: 'authenticated',
      user: { ...customer, email: 'ops@example.com', role: 'OPERATOR' },
    });
    render(<CustomerHeader />);
    openAccountMenu();

    expect(screen.getAllByText('ops@example.com')).toHaveLength(1);
    expect(
      screen.queryAllByRole('link', { name: /내 정보/, hidden: true }),
    ).toHaveLength(0);
    expect(logoutButton()).toBeTruthy();
  });

  it('세션을 확인하는 동안에는 내 계정 · 로그인 · 주 메뉴를 두지 않는다', () => {
    useSessionStore.setState({ status: 'loading', user: null });
    render(<CustomerHeader />);

    expect(screen.queryByRole('button', { name: '내 계정' })).toBeNull();
    expect(
      screen.queryAllByRole('link', { name: '로그인', hidden: true }),
    ).toHaveLength(0);
    expect(screen.queryByRole('link', { name: '견적 받기' })).toBeNull();
  });

  it('왼쪽 위 로고는 이름 붙은 홈 링크다(그림은 읽지 않는다)', () => {
    useSessionStore.setState({ status: 'guest', user: null });
    render(<CustomerHeader />);

    const home = screen.getByRole('link', { name: 'flickdone 홈' });
    expect(home.getAttribute('href')).toBe('/');
    expect(home.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});
