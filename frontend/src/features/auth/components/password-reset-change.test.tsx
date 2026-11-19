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
import { getAccessToken, setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { useSessionStore } from '../stores/session-store';
import { RESET_RATE_LIMITED_MESSAGE } from '../utils/auth-error-message';
import { PasswordResetChange } from './password-reset-change';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const RESET = 'POST /api/v1/auth/password-reset';
const noContent = () => new Response(null, { status: 204 });
const PASSWORD = 'new-password-1';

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
  fireEvent.click(screen.getByRole('button', { name: '비밀번호 바꾸기' }));

describe('PasswordResetChange', () => {
  it('새 비밀번호로 바꾸면 로그인 화면으로 보낸다(바꿨다는 안내)', async () => {
    const calls = fakeBackend({ [RESET]: noContent });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/login?reason=password-changed',
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ token: 'mail-token', password: PASSWORD });
    expect(calls[0]?.headers.get('X-Requested-With')).toBe('XMLHttpRequest');
  });

  it('8자보다 짧거나 확인 칸이 다르면 요청하지 않고 첫 오류 칸으로 포커스한다', () => {
    const calls = fakeBackend({ [RESET]: noContent });
    render(<PasswordResetChange token="mail-token" />);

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

  it('링크를 쓸 수 없으면(400 TOKEN_INVALID) 폼 대신 메일을 다시 받으라고 안내한다', async () => {
    fakeBackend({ [RESET]: () => apiError(400, 'TOKEN_INVALID') });
    render(<PasswordResetChange token="used-token" />);

    fill(PASSWORD);
    submit();

    const title = await screen.findByRole('heading', {
      name: '링크를 쓸 수 없어요',
    });
    expect(document.activeElement).toBe(title);
    expect(
      screen.getByRole('link', { name: '메일 다시 받기' }).getAttribute('href'),
    ).toBe('/password-reset');
    expect(passwordInput('password')).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('관리자 쪽 재설정에서 바꾸면 관리자 로그인으로 보낸다', async () => {
    fakeBackend({ [RESET]: noContent });
    render(<PasswordResetChange token="mail-token" audience="backoffice" />);

    fill(PASSWORD);
    submit();

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/backoffice/login?reason=password-changed',
      ),
    );
  });

  it('관리자 쪽 재설정에서 링크를 쓸 수 없으면 관리자 쪽에서 메일을 다시 받고 관리자 로그인으로 돌아간다', async () => {
    fakeBackend({ [RESET]: () => apiError(400, 'TOKEN_INVALID') });
    render(<PasswordResetChange token="used-token" audience="backoffice" />);

    fill(PASSWORD);
    submit();

    await screen.findByRole('heading', { name: '링크를 쓸 수 없어요' });
    expect(
      screen.getByRole('link', { name: '메일 다시 받기' }).getAttribute('href'),
    ).toBe('/backoffice/password-reset');
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
  });

  it('잘린 링크라 token 형식이 틀려도(400 VALIDATION_FAILED token) 같은 안내', async () => {
    fakeBackend({
      [RESET]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'token', reason: 'x' }] },
          },
        }),
    });
    render(<PasswordResetChange token={'t'.repeat(201)} />);

    fill(PASSWORD);
    submit();

    expect(
      await screen.findByRole('heading', { name: '링크를 쓸 수 없어요' }),
    ).toBeTruthy();
  });

  it('호출 제한(429)이면 폼을 두고 잠시 후 다시 시도 안내, 다시 누를 수 있다', async () => {
    const calls = fakeBackend({
      [RESET]: () => apiError(429, 'RATE_LIMITED'),
    });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(
      RESET_RATE_LIMITED_MESSAGE,
    );
    // 요청이 끝나 버튼이 '바꾸는 중'에서 돌아오면 다시 누를 수 있다
    fireEvent.click(
      await screen.findByRole('button', { name: '비밀번호 바꾸기' }),
    );
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('로그인한 채 그 계정을 바꿨으면 폐기된 로그인을 지우고 로그인 화면으로 보낸다', async () => {
    setAccessToken('old-access-token');
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        publicId: 'u-1',
        email: 'kim@example.com',
        role: 'CUSTOMER',
        name: null,
        phone: null,
      },
    });
    fakeBackend({
      [RESET]: noContent,
      // 비밀번호를 바꾸면 tokenVersion이 올라 옛 토큰 · refresh가 모두 401
      'GET /api/v1/me': () => apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(useSessionStore.getState().status).toBe('guest');
    expect(getAccessToken()).toBeNull();
  });

  it('다른 계정으로 로그인한 채 바꿨으면 로그인 화면으로 보내지 않고 여기서 바꿨다고 알린다', async () => {
    setAccessToken('other-access-token');
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        publicId: 'u-2',
        email: 'other@example.com',
        role: 'CUSTOMER',
        name: null,
        phone: null,
      },
    });
    fakeBackend({
      [RESET]: noContent,
      // 바꾼 것은 링크의 계정이라 지금 로그인은 그대로 살아 있다
      'GET /api/v1/me': () =>
        json(200, {
          publicId: 'u-2',
          email: 'other@example.com',
          role: 'CUSTOMER',
          name: null,
          phone: null,
        }),
    });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    const title = await screen.findByRole('heading', {
      name: '비밀번호를 바꿨어요',
    });
    expect(document.activeElement).toBe(title);
    expect(
      screen.getByRole('link', { name: '계속하기' }).getAttribute('href'),
    ).toBe('/quote/new');
    expect(
      screen.queryByRole('link', { name: '로그인으로 돌아가기' }),
    ).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    expect(useSessionStore.getState().status).toBe('authenticated');
  });

  it('바꾸면 로그인 화면으로 옮기기 전에 새 비밀번호 두 칸을 비운다', async () => {
    fakeBackend({ [RESET]: noContent });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(passwordInput('password').value).toBe('');
    expect(passwordInput('passwordConfirm').value).toBe('');
  });

  it('바꾸지 못해 이 화면에 머물면 새 비밀번호를 그대로 둔다', async () => {
    fakeBackend({ [RESET]: () => apiError(429, 'RATE_LIMITED') });
    render(<PasswordResetChange token="mail-token" />);

    fill(PASSWORD);
    submit();

    expect(await screen.findByText(RESET_RATE_LIMITED_MESSAGE)).toBeTruthy();
    expect(passwordInput('password').value).toBe(PASSWORD);
    expect(passwordInput('passwordConfirm').value).toBe(PASSWORD);
  });

  it('바꾸지 않고 다른 화면으로 옮기면 숨을 때 새 비밀번호 두 칸을 비운다', () => {
    // Next가 다른 화면으로 옮기며 지난 화면을 숨기듯(cacheComponents) Activity로 감싼다
    const view = render(
      <Activity mode="visible">
        <PasswordResetChange token="mail-token" />
      </Activity>,
    );
    fill(PASSWORD);

    view.rerender(
      <Activity mode="hidden">
        <PasswordResetChange token="mail-token" />
      </Activity>,
    );

    expect(passwordInput('password').value).toBe('');
    expect(passwordInput('passwordConfirm').value).toBe('');
  });
});
