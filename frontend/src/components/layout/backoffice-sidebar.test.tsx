// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signOut, useSessionStore } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import { BackofficeSidebar } from './backoffice-sidebar';

const nav = vi.hoisted(() => ({ pathname: '/backoffice/ops/reviews' }));
// 테마 저장소는 처음 쓸 때 주소를 읽는다. 랜딩('/')은 늘 다크라 백오피스 주소에서 시작한다
globalThis.history.replaceState(null, '', '/backoffice/ops/reviews');
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('@/features/auth/stores/session-store', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/auth/stores/session-store')
  >()),
  signOut: vi.fn(),
}));

// 샘플 사용자 (GET /me 응답 모양)
const operator: SessionUser = {
  publicId: 'usr_ops',
  email: 'ops@orinu.example',
  role: 'OPERATOR',
  name: '최운영',
  phone: null,
};
const admin: SessionUser = {
  ...operator,
  publicId: 'usr_admin',
  email: 'admin@orinu.example',
  role: 'ADMIN',
  name: '이관리',
};

afterEach(() => {
  localStorage.clear();
  cleanup();
  vi.clearAllMocks();
  nav.pathname = '/backoffice/ops/reviews';
});

function renderAs(
  user: SessionUser | null,
  status: 'loading' | 'authenticated' = 'authenticated',
) {
  useSessionStore.setState({ status, user });
  render(<BackofficeSidebar />);
  return screen.getByRole('navigation', { name: '백오피스 메뉴' });
}

const linkNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('BackofficeSidebar', () => {
  it('로고는 고객 헤더와 같은 기업 로고(그림)에 백오피스를 붙이고, 첫 화면(09 견적 검토)으로 간다', () => {
    renderAs(operator);
    const home = screen.getByRole('link', {
      name: 'flickdone 백오피스 첫 화면',
    });

    expect(home.getAttribute('href')).toBe('/backoffice/ops/reviews');
    // 임시 표시('f' 상자 · 'flickdone' 글자) 대신 기업 로고 그림. 그림은 읽지 않는다
    const logo = home.querySelector('svg');
    expect(logo?.getAttribute('aria-hidden')).toBe('true');
    expect(logo?.getAttribute('viewBox')).toBe('0 0 458.125 340.625');
    expect(home.textContent).toBe('백오피스');
  });

  it('라이트 · 다크는 로고 줄의 해 · 달 스위치로 바꾸고, 시스템 설정 선택 상자는 두지 않는다', () => {
    renderAs(operator);
    const toggle = screen.getByRole('switch', { name: '다크 모드' });
    const home = screen.getByRole('link', {
      name: 'flickdone 백오피스 첫 화면',
    });

    // 로고와 같은 줄
    expect(toggle.parentElement).toBe(home.parentElement);
    expect(screen.queryByRole('combobox', { name: '화면 테마' })).toBeNull();
    // 누르면 반대 테마로 바뀌고 고른 값을 저장한다
    const before = toggle.getAttribute('aria-checked');
    fireEvent.click(toggle);
    const after = toggle.getAttribute('aria-checked');
    expect(after).not.toBe(before);
    expect(localStorage.getItem('flickdone.theme')).toBe(
      after === 'true' ? 'dark' : 'light',
    );
  });

  it('운영자는 업무·정책 조회 메뉴 6개를 보고 사용자 관리는 보지 못한다', () => {
    const menu = renderAs(operator);
    expect(linkNames(menu)).toEqual([
      '견적 검토',
      '주문 관리',
      '주문 현황',
      '작품 음성 안내',
      '재질 · 후공정 · 단가',
      '검토 조건',
    ]);
    expect(
      within(menu).queryByRole('link', { name: '사용자 · 역할' }),
    ).toBeNull();
  });

  it('관리자는 관리 메뉴까지 7개를 본다', () => {
    const menu = renderAs(admin);
    expect(linkNames(menu)).toEqual([
      '견적 검토',
      '주문 관리',
      '주문 현황',
      '작품 음성 안내',
      '재질 · 후공정 · 단가',
      '검토 조건',
      '사용자 · 역할',
    ]);
    expect(within(menu).getByRole('list', { name: '관리' })).toBeTruthy();
  });

  it('지금 화면의 메뉴를 표시한다', () => {
    nav.pathname = '/backoffice/admin/pricing-policies';
    const menu = renderAs(admin);
    expect(
      within(menu)
        .getByRole('link', { name: '재질 · 후공정 · 단가' })
        .getAttribute('aria-current'),
    ).toBe('true');
    expect(
      within(menu)
        .getByRole('link', { name: '견적 검토' })
        .getAttribute('aria-current'),
    ).toBeNull();
  });

  it('계정 영역에 이름 · 역할과 이메일을 보인다', () => {
    renderAs(operator);
    expect(screen.getByText('최운영')).toBeTruthy();
    expect(screen.getByText('운영자')).toBeTruthy();
    expect(screen.getByText('ops@orinu.example')).toBeTruthy();
  });

  it('이름이 없으면 역할과 이메일만 보인다', () => {
    renderAs({ ...admin, name: null });
    expect(screen.queryByText('이관리')).toBeNull();
    expect(screen.getByText('관리자')).toBeTruthy();
    expect(screen.getByText('admin@orinu.example')).toBeTruthy();
  });

  it('로그인 상태를 되살리는 중에는 계정 영역을 비워 둔다', () => {
    renderAs(null, 'loading');
    expect(screen.queryByRole('button', { name: '로그아웃' })).toBeNull();
  });

  it('로그아웃을 누르면 서버 로그아웃을 부른다', async () => {
    vi.mocked(signOut).mockResolvedValue();
    renderAs(operator);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('로그아웃에 실패하면 다시 시도를 안내한다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    renderAs(operator);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '로그아웃' }));
    });
    expect(screen.getByRole('alert').textContent).toContain(
      '로그아웃하지 못했어요',
    );
  });

  it('좁은 화면 메뉴 버튼으로 메뉴를 여닫고, Esc로 닫는다', () => {
    renderAs(operator);
    const toggle = screen.getByRole('button', { name: '메뉴 열기' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(toggle, { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('메뉴 열기');
  });
});
