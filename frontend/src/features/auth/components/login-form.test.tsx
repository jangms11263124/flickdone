// @vitest-environment jsdom
import { Activity } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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
  const show = () =>
    view.rerender(
      <Activity mode="visible">
        <LoginForm />
      </Activity>,
    );
  return { hide, show };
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
    // 틀렸다는 알림 아래에서 바로 비밀번호 찾기로 갈 수 있다
    expect(
      within(screen.getByRole('alert'))
        .getByRole('link', { name: '비밀번호 찾기' })
        .getAttribute('href'),
    ).toBe('/password-reset');
  });

  it('탭 없이 제목 하나만 두고, 가입으로 가는 길은 아래 문장 링크 하나다 (돌아갈 주소를 이어 붙임)', () => {
    render(<LoginForm />);

    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getAllByRole('heading', { name: '로그인' })).toHaveLength(1);
    const signup = screen.getAllByRole('link', { name: '회원가입' });
    expect(signup).toHaveLength(1);
    expect(signup[0]?.getAttribute('href')).toBe(
      '/signup?next=%2Fquotes%2FQ-1',
    );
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
    // 로그인 유지도 준비 중이 아니다 (S15P31D110-206)
    expect(screen.queryAllByText('준비 중')).toHaveLength(0);
  });

  it('비밀번호 찾기는 비밀번호 칸 아래, 로그인 상태 유지와 같은 줄 오른쪽에 둔다 (4차 QA 12번)', () => {
    render(<LoginForm />);
    const remember = screen.getByRole('checkbox', { name: '로그인 상태 유지' });
    const find = screen.getByRole('link', { name: '비밀번호 찾기' });

    // 키보드 · 읽는 순서: 비밀번호 칸 → 로그인 상태 유지 → 비밀번호 찾기
    expect(
      passwordInput().compareDocumentPosition(remember) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      remember.compareDocumentPosition(find) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 같은 줄: 둘이 한 칸(양 끝 맞춤) 안에 있다. 라벨 줄 위로 띄우지 않는다
    const row = find.parentElement;
    expect(row?.contains(remember)).toBe(true);
    expect(row?.className).toContain('justify-between');
    expect(find.className).not.toContain('absolute top-0');
  });

  it('처음이세요?와 회원가입 링크 사이를 띄운다 (4차 QA 13번)', () => {
    render(<LoginForm />);
    const signup = screen
      .getAllByRole('link', { name: '회원가입' })
      .find((link) => link.parentElement?.textContent?.includes('처음이세요?'));

    expect(signup?.className).toContain('ml-2');
  });

  it('로그인 유지는 꺼 둔 채로 시작하고, 그대로 로그인하면 rememberMe: false를 보낸다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/login': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    render(<LoginForm />);
    const remember = screen.getByRole('checkbox', { name: '로그인 상태 유지' });
    expect((remember as HTMLInputElement).checked).toBe(false);
    expect((remember as HTMLInputElement).disabled).toBe(false);

    fillAndSubmit();

    await screen.findByText('이메일과 비밀번호를 다시 확인해주세요.');
    expect(calls[0]?.body).toEqual({
      email: 'buyer@example.com',
      password: TYPED_PASSWORD,
      rememberMe: false,
    });
  });

  it('로그인 유지를 체크하면 rememberMe: true를 보낸다 (14일 유지)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/login': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    render(<LoginForm />);
    fireEvent.click(screen.getByRole('checkbox', { name: '로그인 상태 유지' }));

    fillAndSubmit();

    await screen.findByText('이메일과 비밀번호를 다시 확인해주세요.');
    expect(calls[0]?.body).toMatchObject({ rememberMe: true });
  });

  it('다른 화면으로 옮겨 숨으면 로그인 유지 체크도 끈다', () => {
    const { hide, show } = renderLogin();
    fireEvent.click(screen.getByRole('checkbox', { name: '로그인 상태 유지' }));
    hide();
    show();
    expect(
      (
        screen.getByRole('checkbox', {
          name: '로그인 상태 유지',
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
  });
});
