// @vitest-environment jsdom
import { Activity } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { useSessionStore } from '../stores/session-store';
import { ACCEPT_RATE_LIMITED_MESSAGE } from '../utils/auth-error-message';
import { AcceptInviteForm } from './accept-invite-form';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const ACCEPT = 'POST /api/v1/auth/accept-invite';
const noContent = () => new Response(null, { status: 204 });
const PASSWORD = 'invite-password-1';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  router.replace.mockReset();
  setAccessToken(null);
  useSessionStore.setState({ status: 'loading', user: null });
});

const passwordInput = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const fill = (password: string, confirm = password) => {
  fireEvent.change(passwordInput('password'), {
    target: { value: password },
  });
  fireEvent.change(passwordInput('passwordConfirm'), {
    target: { value: confirm },
  });
};
const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: '계정 활성화' }));

describe('AcceptInviteForm', () => {
  it('비밀번호를 정하면 토큰과 함께 보내고 로그인 화면으로 보낸다(활성화했다는 안내)', async () => {
    const calls = fakeBackend({ [ACCEPT]: noContent });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/backoffice/login?reason=invite-accepted',
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ token: 'mail-token', password: PASSWORD });
    // 공개 API라 로그인 토큰을 붙이지 않는다
    expect(calls[0]?.headers.get('Authorization')).toBeNull();
  });

  it('8자보다 짧거나 확인 칸이 다르면 요청하지 않고 첫 오류 칸으로 포커스한다', () => {
    const calls = fakeBackend({ [ACCEPT]: noContent });
    render(<AcceptInviteForm token="mail-token" />);

    fill('short');
    submit();
    expect(document.activeElement).toBe(passwordInput('password'));
    expect(screen.getByText('비밀번호를 8자 이상 입력해주세요.')).toBeTruthy();

    fill(PASSWORD, `${PASSWORD}x`);
    submit();
    expect(document.activeElement).toBe(passwordInput('passwordConfirm'));
    expect(screen.getByText('위 비밀번호와 똑같이 입력해주세요.')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('요청 중에는 한 번만 보내고, 수락한 뒤에는 옮겨 갈 때까지 버튼을 잠근다', async () => {
    let finish: (response: Response) => void = () => undefined;
    const calls = fakeBackend({
      [ACCEPT]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();
    const form = document.querySelector('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(calls).toHaveLength(1));

    finish(noContent());
    await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /활성화하는 중/ })).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('링크를 쓸 수 없으면(400 TOKEN_INVALID) 폼 대신 안내하고 로그인으로 이어 준다', async () => {
    fakeBackend({ [ACCEPT]: () => apiError(400, 'TOKEN_INVALID') });
    render(<AcceptInviteForm token="used-token" />);

    fill(PASSWORD);
    submit();

    const title = await screen.findByRole('heading', {
      name: '초대 링크를 쓸 수 없어요',
    });
    expect(document.activeElement).toBe(title);
    expect(
      screen.getByRole('link', { name: '로그인하기' }).getAttribute('href'),
    ).toBe('/backoffice/login');
    expect(screen.getByText(/관리자에게 초대 메일을 다시 보내/)).toBeTruthy();
    expect(passwordInput('password')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('잘린 링크라 token 형식이 틀려도(400 VALIDATION_FAILED token) 같은 안내', async () => {
    fakeBackend({
      [ACCEPT]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'token', reason: 'x' }] },
          },
        }),
    });
    render(<AcceptInviteForm token={'t'.repeat(201)} />);

    fill(PASSWORD);
    submit();

    expect(
      await screen.findByRole('heading', { name: '초대 링크를 쓸 수 없어요' }),
    ).toBeTruthy();
  });

  it('서버가 비밀번호 길이를 거절하면 비밀번호 칸 오류로 알리고 포커스한다', async () => {
    fakeBackend({
      [ACCEPT]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'password', reason: 'x' }] },
          },
        }),
    });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    expect(
      await screen.findByText('비밀번호를 8자 이상 입력해주세요.'),
    ).toBeTruthy();
    expect(document.activeElement).toBe(passwordInput('password'));
  });

  it('호출 제한(429)이면 폼을 두고 잠시 후 다시 시도 안내, 다시 누를 수 있다', async () => {
    const calls = fakeBackend({
      [ACCEPT]: () => apiError(429, 'RATE_LIMITED'),
    });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(
      ACCEPT_RATE_LIMITED_MESSAGE,
    );
    // 입력한 비밀번호는 그대로 두고, 요청이 끝나 버튼이 돌아오면 다시 누를 수 있다
    expect(passwordInput('password').value).toBe(PASSWORD);
    fireEvent.click(await screen.findByRole('button', { name: '계정 활성화' }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('연결이 끊기면 폼을 두고 다시 시도 안내', async () => {
    fakeBackend({
      [ACCEPT]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(
      '잠시 후 다시 시도해주세요.',
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('다른 계정으로 로그인한 채 수락했으면 로그인 화면으로 보내지 않고 여기서 알린다', async () => {
    setAccessToken('other-access-token');
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        publicId: 'u-2',
        email: 'other@example.com',
        role: 'ADMIN',
        name: null,
        phone: null,
      },
    });
    const calls = fakeBackend({ [ACCEPT]: noContent });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    const title = await screen.findByRole('heading', {
      name: '계정을 활성화했어요',
    });
    expect(document.activeElement).toBe(title);
    expect(
      screen.getByRole('link', { name: '계속하기' }).getAttribute('href'),
    ).toBe('/backoffice/ops/reviews');
    expect(
      screen.queryByRole('link', { name: '로그인으로 돌아가기' }),
    ).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    // 수락은 지금 로그인을 건드리지 않는다
    expect(useSessionStore.getState().status).toBe('authenticated');
    expect(calls).toHaveLength(1);
  });

  it('수락하면 로그인 화면으로 옮기기 전에 비밀번호 두 칸을 비운다', async () => {
    fakeBackend({ [ACCEPT]: noContent });
    render(<AcceptInviteForm token="mail-token" />);

    fill(PASSWORD);
    submit();

    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(passwordInput('password').value).toBe('');
    expect(passwordInput('passwordConfirm').value).toBe('');
  });

  it('수락하지 않고 다른 화면으로 옮기면 숨을 때 비밀번호 두 칸을 비운다', () => {
    // Next가 다른 화면으로 옮기며 지난 화면을 숨기듯(cacheComponents) Activity로 감싼다
    const view = render(
      <Activity mode="visible">
        <AcceptInviteForm token="mail-token" />
      </Activity>,
    );
    fill(PASSWORD);

    view.rerender(
      <Activity mode="hidden">
        <AcceptInviteForm token="mail-token" />
      </Activity>,
    );

    expect(passwordInput('password').value).toBe('');
    expect(passwordInput('passwordConfirm').value).toBe('');
  });
});
