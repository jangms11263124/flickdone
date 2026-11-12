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
import {
  apiError,
  countCalls,
  type BackendCall,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';
import type { AdminUser } from '../api/admin-users-api';
import { AdminUserList } from './admin-user-list';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const LIST = 'GET /api/v1/admin/users';
const INVITE = 'POST /api/v1/admin/users/invite';
const REINVITE = 'POST /api/v1/admin/users/usr_2/reinvite';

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
const created: AdminUser = {
  publicId: 'usr_9',
  email: 'new-admin@example.com',
  name: '이관리',
  role: 'ADMIN',
  status: 'INVITED',
  createdAt: '2026-11-05T01:00:00.000Z',
};
const page = (items: AdminUser[]) => ({
  items,
  page: 1,
  size: 20,
  total: items.length,
});

beforeEach(() => setAccessToken('test-token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function openInvite() {
  fireEvent.click(await screen.findByRole('button', { name: '운영자 초대' }));
  return screen.findByRole('dialog');
}
// 목록의 조회 조건에도 '역할' 라벨이 있어 대화상자 안에서만 찾는다
const type = (label: string, value: string) =>
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), {
    target: { value },
  });
const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: '초대 메일 보내기' }));
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => call.method === 'POST');

describe('운영자 초대', () => {
  it('이메일이 비었거나 틀리면 요청 없이 이메일 칸에 알려 준다', async () => {
    const calls = fakeBackend({ [LIST]: () => json(200, page([admin])) });
    render(<AdminUserList />);
    await openInvite();
    submit();
    expect(await screen.findByText('이메일을 입력해주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('이메일'));
    type('이메일', 'op@example');
    submit();
    expect(await screen.findByText(INVALID_EMAIL_MESSAGE)).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
  });

  it('초대하면 요청을 보내 닫고, 결과를 알리고 목록을 다시 불러온다', async () => {
    let listed = 0;
    const calls = fakeBackend({
      [LIST]: () =>
        json(200, page(listed++ === 0 ? [admin] : [created, admin])),
      [INVITE]: () => json(201, created),
    });
    render(<AdminUserList />);
    await openInvite();
    type('이메일', ' new-admin@example.com ');
    type('이름 (선택)', '이관리');
    type('역할', 'ADMIN');
    submit();
    const notice = await screen.findByText(/초대 메일을 보냈어요/);
    expect(notice.textContent).toContain('new-admin@example.com');
    expect(posts(calls)[0].body).toEqual({
      email: 'new-admin@example.com',
      name: '이관리',
      role: 'ADMIN',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('table').textContent).toContain(
        'new-admin@example.com',
      ),
    );
    expect(countCalls(calls, LIST)).toBe(2);
  });

  it('요청 중에는 다시 눌러도 한 번만 보내고 닫히지 않는다', async () => {
    let finish: (response: Response) => void = () => undefined;
    const calls = fakeBackend({
      [LIST]: () => json(200, page([admin])),
      [INVITE]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    render(<AdminUserList />);
    const dialog = await openInvite();
    type('이메일', 'op@example.com');
    submit();
    const button = await screen.findByRole('button', { name: /초대 중/ });
    fireEvent.click(button);
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    finish(json(201, created));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });

  it('이미 있는 이메일이면 이메일 칸에 알리고 열어 둔다', async () => {
    fakeBackend({
      [LIST]: () => json(200, page([admin])),
      [INVITE]: () => apiError(409, 'EMAIL_ALREADY_EXISTS'),
    });
    render(<AdminUserList />);
    await openInvite();
    type('이메일', 'admin@example.com');
    submit();
    expect(await screen.findByText(/이미 가입했거나 초대한/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByLabelText('이메일').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(
      screen
        .getByRole('button', { name: '초대 메일 보내기' })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  it('서버만 거절하는 이메일이면 이메일 칸에 알리고 포커스를 옮긴다', async () => {
    fakeBackend({
      [LIST]: () => json(200, page([admin])),
      [INVITE]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'VALIDATION_FAILED',
            details: { fields: [{ path: 'email', reason: 'Invalid email' }] },
          },
        }),
    });
    render(<AdminUserList />);
    await openInvite();
    type('이메일', 'someone@withdrawn.invalid');
    // 이름 칸으로 포커스가 가 있어도 이메일 칸으로 돌아온다
    screen.getByLabelText('이름 (선택)').focus();
    submit();
    expect(await screen.findByText(INVALID_EMAIL_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    const email = screen.getByLabelText('이메일');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(email);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('서버에 닿았는지 모를 때는 알리고 목록을 다시 불러온다', async () => {
    const calls = fakeBackend({
      [LIST]: () => json(200, page([admin])),
      [INVITE]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    render(<AdminUserList />);
    await openInvite();
    type('이메일', 'op@example.com');
    submit();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('확인하지 못했어요');
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });

  it('권한이 없으면 초대 버튼을 보이지 않는다', async () => {
    fakeBackend({ [LIST]: () => apiError(403, 'FORBIDDEN') });
    render(<AdminUserList />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: '운영자 초대' })).toBeNull();
  });
});

describe('초대 다시 보내기', () => {
  it('초대 대기 계정에만 보인다', async () => {
    fakeBackend({ [LIST]: () => json(200, page([admin, invited, disabled])) });
    render(<AdminUserList />);
    await screen.findByRole('table');
    expect(
      screen.getAllByRole('button', { name: /초대 다시 보내기/ }),
    ).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'new-op@example.com 초대 다시 보내기',
      }),
    ).toBeTruthy();
  });

  it('요청 중에는 막고, 끝나면 알리고 목록을 다시 불러온다', async () => {
    let finish: (response: Response) => void = () => undefined;
    const calls = fakeBackend({
      [LIST]: () => json(200, page([admin, invited])),
      [REINVITE]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    render(<AdminUserList />);
    await screen.findByRole('table');
    const button = screen.getByRole('button', { name: /초대 다시 보내기/ });
    fireEvent.click(button);
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true));
    fireEvent.click(button);
    finish(json(204));
    const notice = await screen.findByText(/다시 보냈어요/);
    expect(notice.textContent).toContain('new-op@example.com');
    expect(countCalls(calls, REINVITE)).toBe(1);
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });

  it('이미 초대 대기가 아니면 알리고 목록을 다시 불러온다', async () => {
    let listed = 0;
    const calls = fakeBackend({
      [LIST]: () =>
        json(
          200,
          page(
            listed++ === 0
              ? [admin, invited]
              : [admin, { ...invited, status: 'ACTIVE' }],
          ),
        ),
      [REINVITE]: () => apiError(409, 'INVALID_STATUS_TRANSITION'),
    });
    render(<AdminUserList />);
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: /초대 다시 보내기/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('초대 대기 상태가 아니에요');
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /초대 다시 보내기/ }),
      ).toBeNull(),
    );
    expect(countCalls(calls, LIST)).toBe(2);
  });

  it('보내지 못하면 알리고 목록은 그대로 둔다', async () => {
    const calls = fakeBackend({
      [LIST]: () => json(200, page([admin, invited])),
      [REINVITE]: () => apiError(500, 'INTERNAL'),
    });
    render(<AdminUserList />);
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: /초대 다시 보내기/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('다시 보내지 못했어요');
    expect(countCalls(calls, LIST)).toBe(1);
    expect(
      screen
        .getByRole('button', { name: /초대 다시 보내기/ })
        .hasAttribute('disabled'),
    ).toBe(false);
  });
});
