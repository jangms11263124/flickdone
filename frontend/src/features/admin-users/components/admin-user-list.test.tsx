// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import type { AdminUser } from '../api/admin-users-api';
import { AdminUserList } from './admin-user-list';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => navigation.router,
}));

const admin: AdminUser = {
  publicId: 'usr_1',
  email: 'admin@example.com',
  name: '김관리',
  role: 'ADMIN',
  status: 'ACTIVE',
  createdAt: '2026-11-01T15:30:00.000Z',
};
const invited: AdminUser = {
  publicId: 'usr_2',
  email: 'new-op@example.com',
  name: null,
  role: 'OPERATOR',
  status: 'INVITED',
  createdAt: '2026-11-03T01:00:00.000Z',
};
const disabled: AdminUser = {
  publicId: 'usr_3',
  email: 'old@example.com',
  name: '박고객',
  role: 'CUSTOMER',
  status: 'DISABLED',
  createdAt: '2026-10-20T01:00:00.000Z',
};
const page = (items: AdminUser[], total = items.length, size = 20) => ({
  items,
  page: 1,
  size,
  total,
});
const queryOf = (path: string) =>
  new URL(path, 'https://users.invalid').searchParams;
/** 조회 조건 선택 칸(label)에서 value를 고른다 */
const chooseFilter = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  setAccessToken('test-token');
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('관리자 사용자 목록', () => {
  it('불러오는 동안 안내하고 사용자의 이메일·이름·역할·상태·등록일(KST)을 보인다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/admin/users': () =>
        json(200, page([admin, invited, disabled])),
    });
    render(<AdminUserList />);
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    const table = await screen.findByRole('table', { name: '사용자 목록' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // 역할·상태는 코드가 아니라 한글로 보이고, 이름이 없으면 "이름 없음"이다
    expect(rows[0].textContent).toBe(
      'admin@example.com김관리관리자사용 중2026-11-02관리',
    );
    expect(rows[1].textContent).toBe(
      'new-op@example.com이름 없음운영자초대 대기2026-11-03다시 보내기관리',
    );
    expect(rows[2].textContent).toBe(
      'old@example.com박고객고객비활성2026-10-20',
    );
    expect(screen.getByText('조회 결과 3명')).toBeTruthy();
    expect(calls[0].headers.get('Authorization')).toBe('Bearer test-token');
    expect(Object.fromEntries(queryOf(calls[0].path))).toEqual({
      page: '1',
      size: '20',
    });
  });

  it('주소의 조건으로 조회하고, 역할·상태를 고르면 1쪽부터 주소를 바꾼다', async () => {
    navigation.search = 'role=OPERATOR&status=INVITED&page=2';
    const calls = fakeBackend({
      'GET /api/v1/admin/users': () => json(200, page([invited], 41)),
    });
    render(<AdminUserList />);
    await screen.findByRole('table');
    expect(Object.fromEntries(queryOf(calls[0].path))).toEqual({
      role: 'OPERATOR',
      status: 'INVITED',
      page: '2',
      size: '20',
    });
    expect((screen.getByLabelText('역할') as HTMLSelectElement).value).toBe(
      'OPERATOR',
    );
    chooseFilter('역할', 'ADMIN');
    expect(navigation.router.replace).toHaveBeenLastCalledWith(
      '/backoffice/admin/users?role=ADMIN&status=INVITED',
      { scroll: false },
    );
    chooseFilter('상태', '');
    expect(navigation.router.replace).toHaveBeenLastCalledWith(
      '/backoffice/admin/users?role=OPERATOR',
      { scroll: false },
    );
  });

  it('쪽 이동 링크는 조건을 유지한다', async () => {
    navigation.search = 'role=CUSTOMER&page=2';
    fakeBackend({
      'GET /api/v1/admin/users': () => json(200, page([disabled], 45)),
    });
    render(<AdminUserList />);
    await screen.findByRole('table');
    expect(
      screen.getByRole('link', { name: '다음 페이지' }).getAttribute('href'),
    ).toBe('/backoffice/admin/users?role=CUSTOMER&page=3');
    expect(
      screen.getByRole('link', { name: '이전 페이지' }).getAttribute('href'),
    ).toBe('/backoffice/admin/users?role=CUSTOMER');
  });

  it('조건에 맞는 사용자가 없으면 안내하고 조건 초기화 링크를 둔다', async () => {
    navigation.search = 'status=DISABLED';
    fakeBackend({ 'GET /api/v1/admin/users': () => json(200, page([])) });
    render(<AdminUserList />);
    expect(
      await screen.findByText('조건에 맞는 사용자가 없어요.'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '조회 조건 초기화' })
        .getAttribute('href'),
    ).toBe('/backoffice/admin/users');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('조건 없이 비어 있으면 초기화 링크 없이 안내만 한다', async () => {
    fakeBackend({ 'GET /api/v1/admin/users': () => json(200, page([])) });
    render(<AdminUserList />);
    expect(await screen.findByText('아직 사용자가 없어요.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '조회 조건 초기화' })).toBeNull();
  });

  it('끝을 넘은 페이지이면 첫 페이지로 돌아가는 링크를 보인다', async () => {
    navigation.search = 'role=ADMIN&page=9';
    fakeBackend({ 'GET /api/v1/admin/users': () => json(200, page([], 3)) });
    render(<AdminUserList />);
    expect(
      await screen.findByText('이 페이지에는 사용자가 없어요.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '첫 페이지' }).getAttribute('href'),
    ).toBe('/backoffice/admin/users?role=ADMIN');
  });

  it('긴 이메일·이름은 칸에서 줄여 보이고 전체는 title로 남긴다', async () => {
    const longEmail = `${'a'.repeat(70)}@example.com`;
    const longName = '가'.repeat(60);
    fakeBackend({
      'GET /api/v1/admin/users': () =>
        json(200, page([{ ...admin, email: longEmail, name: longName }])),
    });
    render(<AdminUserList />);
    const cell = await screen.findByRole('rowheader', { name: longEmail });
    expect(cell.getAttribute('title')).toBe(longEmail);
    expect(cell.className).toContain('truncate');
    const name = screen.getByText(longName);
    expect(name.getAttribute('title')).toBe(longName);
    expect(name.className).toContain('truncate');
  });

  it('조회에 실패하면 안내하고 다시 시도로 다시 조회한다', async () => {
    let fail = true;
    const calls = fakeBackend({
      'GET /api/v1/admin/users': () =>
        fail ? apiError(500, 'INTERNAL') : json(200, page([admin])),
    });
    render(<AdminUserList />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('불러오지 못했어요');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('table');
    expect(calls).toHaveLength(2);
  });

  it('403이면 관리자 전용이라고 안내하고 다시 시도를 보이지 않는다', async () => {
    fakeBackend({
      'GET /api/v1/admin/users': () => apiError(403, 'FORBIDDEN'),
    });
    render(<AdminUserList />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('관리자만');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('조건을 바꾸면 이전 조건의 늦은 응답이 새 화면을 덮지 않는다', async () => {
    const pending: Array<(response: Response) => void> = [];
    fakeBackend({
      'GET /api/v1/admin/users': () =>
        new Promise<Response>((resolve) => pending.push(resolve)),
    });
    const view = render(<AdminUserList />);
    await waitFor(() => expect(pending).toHaveLength(1));
    navigation.search = 'role=ADMIN';
    view.rerender(<AdminUserList />);
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[1](json(200, page([admin])));
    await screen.findByRole('table');
    pending[0](json(200, page([disabled])));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const table = screen.getByRole('table');
    expect(table.textContent).toContain('admin@example.com');
    expect(table.textContent).not.toContain('old@example.com');
  });
});
