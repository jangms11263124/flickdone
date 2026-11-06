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
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { AdminUser } from '../api/admin-users-api';
import { AdminUserList } from './admin-user-list';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const LIST = 'GET /api/v1/admin/users';
const PATCH_OP = 'PATCH /api/v1/admin/users/usr_2';

const me: AdminUser = {
  publicId: 'usr_1',
  email: 'admin@example.com',
  name: '김관리',
  role: 'ADMIN',
  status: 'ACTIVE',
  createdAt: '2026-11-01T15:30:00.000Z',
};
const operator: AdminUser = {
  publicId: 'usr_2',
  email: 'op@example.com',
  name: '박운영',
  role: 'OPERATOR',
  status: 'ACTIVE',
  createdAt: '2026-11-03T01:00:00.000Z',
};
const customer: AdminUser = {
  publicId: 'usr_3',
  email: 'customer@example.com',
  name: '최고객',
  role: 'CUSTOMER',
  status: 'ACTIVE',
  createdAt: '2026-10-20T01:00:00.000Z',
};
const page = (items: AdminUser[]) => ({
  items,
  page: 1,
  size: 20,
  total: items.length,
});

beforeEach(() => {
  setAccessToken('test-token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'admin@example.com',
      role: 'ADMIN',
      name: '김관리',
      phone: null,
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useSessionStore.setState({ status: 'loading', user: null });
});

async function openManage(email: string) {
  fireEvent.click(
    await screen.findByRole('button', { name: `${email} 계정 관리` }),
  );
  return screen.findByRole('dialog');
}
const choose = (label: string, value: string) =>
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), {
    target: { value },
  });
const patches = (calls: BackendCall[]) =>
  calls.filter((call) => call.method === 'PATCH');

describe('관리 버튼', () => {
  it('내 계정과 고객 계정에는 관리 버튼이 없고, 내 계정은 표시한다', async () => {
    fakeBackend({ [LIST]: () => json(200, page([me, operator, customer])) });
    render(<AdminUserList />);
    await screen.findByRole('table');
    expect(screen.getAllByRole('button', { name: /계정 관리/ })).toHaveLength(
      1,
    );
    expect(
      screen.getByRole('button', { name: 'op@example.com 계정 관리' }),
    ).toBeTruthy();
    expect(screen.getByText('내 계정')).toBeTruthy();
  });
});

describe('역할·상태 변경', () => {
  it('바꾼 값이 없으면 저장할 수 없다', async () => {
    fakeBackend({ [LIST]: () => json(200, page([me, operator])) });
    render(<AdminUserList />);
    await openManage('op@example.com');
    expect(
      screen.getByRole('button', { name: '저장' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('역할을 바꾸면 바뀐 값만 보내고, 닫고 알린 뒤 목록을 다시 불러온다', async () => {
    let listed = 0;
    const calls = fakeBackend({
      [LIST]: () =>
        json(
          200,
          page(
            listed++ === 0
              ? [me, operator]
              : [me, { ...operator, role: 'ADMIN' }],
          ),
        ),
      [PATCH_OP]: () => json(200, { ...operator, role: 'ADMIN' }),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('역할', 'ADMIN');
    expect(screen.getByText(/바로 로그아웃돼요/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const notice = await screen.findByText(/역할을 관리자\(으\)로 바꿨어요/);
    expect(notice.textContent).toContain('다시 로그인해야 해요');
    expect(patches(calls)[0].body).toEqual({ role: 'ADMIN' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });

  it('비활성화는 위험 버튼으로 보내고, 요청 중에는 한 번만 보낸다', async () => {
    let finish: (response: Response) => void = () => undefined;
    const calls = fakeBackend({
      [LIST]: () => json(200, page([me, operator])),
      [PATCH_OP]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    render(<AdminUserList />);
    const dialog = await openManage('op@example.com');
    choose('상태', 'DISABLED');
    expect(screen.getByText(/다시 로그인할 수 없어요/)).toBeTruthy();
    const button = screen.getByRole('button', { name: '비활성화' });
    expect(button.getAttribute('data-variant')).toBe('danger');
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /저장 중/ })).toBeTruthy(),
    );
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
    expect(screen.getByRole('dialog')).toBeTruthy();
    finish(json(200, { ...operator, status: 'DISABLED' }));
    await screen.findByText(/비활성화했어요/);
    expect(patches(calls)).toHaveLength(1);
    expect(patches(calls)[0].body).toEqual({ status: 'DISABLED' });
  });

  it('비활성 계정은 다시 활성화할 수 있다', async () => {
    const disabled = { ...operator, status: 'DISABLED' as const };
    const calls = fakeBackend({
      [LIST]: () => json(200, page([me, disabled])),
      [PATCH_OP]: () => json(200, { ...disabled, status: 'ACTIVE' }),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('상태', 'ACTIVE');
    expect(screen.getByText(/초대 대기로 돌아가요/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(/다시 활성화했어요/)).toBeTruthy();
    expect(patches(calls)[0].body).toEqual({ status: 'ACTIVE' });
  });

  it('비밀번호가 없던 초대 계정을 활성화하면 초대 대기로 돌아왔다고 재초대를 안내한다', async () => {
    const disabled = { ...operator, status: 'DISABLED' as const };
    fakeBackend({
      [LIST]: () => json(200, page([me, disabled])),
      [PATCH_OP]: () => json(200, { ...disabled, status: 'INVITED' }),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('상태', 'ACTIVE');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const notice = await screen.findByText(/초대 대기로 되돌렸어요/);
    expect(notice.textContent).toContain('초대 메일을 다시 보내야');
    expect(notice.textContent).not.toContain('로그인');
  });

  it('초대 대기 계정은 비활성으로만 바꿀 수 있다', async () => {
    const invited = { ...operator, status: 'INVITED' as const };
    fakeBackend({ [LIST]: () => json(200, page([me, invited])) });
    render(<AdminUserList />);
    await openManage('op@example.com');
    const options = within(screen.getByRole('dialog'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options).toEqual(['운영자', '관리자', '초대 대기', '비활성']);
  });

  it('자기 자신이나 마지막 관리자라는 거절은 대화상자에 알리고 열어 둔다', async () => {
    fakeBackend({
      [LIST]: () => json(200, page([me, operator])),
      [PATCH_OP]: () => apiError(409, 'LAST_ADMIN'),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('상태', 'DISABLED');
    fireEvent.click(screen.getByRole('button', { name: '비활성화' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('마지막 활성 관리자');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('화면이 낡아 거절되면 닫고 알리고 목록을 다시 불러온다', async () => {
    let listed = 0;
    const calls = fakeBackend({
      [LIST]: () =>
        json(
          200,
          page(
            listed++ === 0
              ? [me, operator]
              : [me, { ...operator, status: 'INVITED' }],
          ),
        ),
      [PATCH_OP]: () => apiError(409, 'INVALID_STATUS_TRANSITION'),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('상태', 'DISABLED');
    fireEvent.click(screen.getByRole('button', { name: '비활성화' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('초대 수락 전');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });

  it('서버에 닿았는지 모를 때는 알리고 목록을 다시 불러온다', async () => {
    const calls = fakeBackend({
      [LIST]: () => json(200, page([me, operator])),
      [PATCH_OP]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    render(<AdminUserList />);
    await openManage('op@example.com');
    choose('역할', 'ADMIN');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('확인하지 못했어요');
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });
});
