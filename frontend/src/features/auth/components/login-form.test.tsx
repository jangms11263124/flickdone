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
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { useSessionStore } from '../stores/session-store';
import { LoginForm } from './login-form';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('next=%2Fquotes%2FQ-1'),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const HANDED_EMAIL = 'flickdone:login-email';
// 시험용 값이다. 실제 계정 비밀번호가 아니다
const TYPED_PASSWORD = 'typed-in-test-1';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  useSessionStore.setState({ status: 'loading', user: null });
});

// 숨은 화면의 입력은 역할로 찾을 수 없어 라벨로 찾는다
const emailInput = () => screen.getByLabelText('이메일') as HTMLInputElement;
const passwordInput = () =>
  screen.getByLabelText('비밀번호') as HTMLInputElement;

/** Next가 다른 화면으로 옮기며 지난 화면을 숨기듯(cacheComponents) Activity로 감싼다 */
function renderLogin() {
  const view = render(
    <Activity mode="visible">
      <LoginForm />
    </Activity>,
  );
  const hide = () =>
    view.rerender(
      <Activity mode="hidden">
        <LoginForm />
      </Activity>,
    );
  return { hide };
}

function fillAndSubmit() {
  fireEvent.change(emailInput(), { target: { value: 'buyer@example.com' } });
  fireEvent.change(passwordInput(), { target: { value: TYPED_PASSWORD } });
  fireEvent.click(screen.getByRole('button', { name: '로그인' }));
}

describe('LoginForm', () => {
  it('가입 화면에서 넘겨받은 이메일을 채우고, 한 번 쓴 값은 지운다', () => {
    sessionStorage.setItem(HANDED_EMAIL, 'taken@example.com');
    render(<LoginForm />);

    expect(emailInput().value).toBe('taken@example.com');
    expect(sessionStorage.getItem(HANDED_EMAIL)).toBeNull();
  });

  it('넘겨받은 이메일이 없으면 비워 둔다', () => {
    render(<LoginForm />);
    expect(emailInput().value).toBe('');
  });

  it('로그인에 성공하면 다른 화면으로 옮기기 전에 비밀번호 칸을 비운다', async () => {
    fakeBackend({
      'POST /api/v1/auth/login': () =>
        json(200, { accessToken: 'token', expiresIn: 900 }),
      'GET /api/v1/me': () =>
        json(200, {
          publicId: 'usr_1',
          email: 'buyer@example.com',
          role: 'CUSTOMER',
          name: null,
          phone: null,
        }),
    });
    const { hide } = renderLogin();
    fillAndSubmit();
    // 아직 이 화면이 보이는 동안(옮기기 전)
    await waitFor(() => expect(passwordInput().value).toBe(''));
    expect(useSessionStore.getState().status).toBe('authenticated');

    // Next가 옮기며 이 화면을 숨긴 뒤에도 비어 있고, 이메일은 남는다
    hide();
    expect(passwordInput().value).toBe('');
    expect(emailInput().value).toBe('buyer@example.com');
  });

  it('로그인에 실패해 이 화면에 머물면 비밀번호를 그대로 둔다', async () => {
    fakeBackend({
      'POST /api/v1/auth/login': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    renderLogin();
    fillAndSubmit();

    expect(
      await screen.findByText('이메일과 비밀번호를 다시 확인해주세요.'),
    ).toBeTruthy();
    expect(passwordInput().value).toBe(TYPED_PASSWORD);
  });

  it('로그인하지 않고 다른 화면으로 옮기면 숨을 때 비밀번호만 비우고 이메일은 남긴다', () => {
    const { hide } = renderLogin();
    fireEvent.change(emailInput(), { target: { value: 'buyer@example.com' } });
    fireEvent.change(passwordInput(), { target: { value: TYPED_PASSWORD } });

    hide();

    expect(passwordInput().value).toBe('');
    expect(emailInput().value).toBe('buyer@example.com');
  });

  it('비밀번호 찾기는 준비 중이 아니라 재설정 화면으로 간다', () => {
    render(<LoginForm />);

    expect(
      screen.getByRole('link', { name: '비밀번호 찾기' }).getAttribute('href'),
    ).toBe('/password-reset');
    expect(screen.getAllByText('준비 중')).toHaveLength(1); // 로그인 유지만
  });
});
