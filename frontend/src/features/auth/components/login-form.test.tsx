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
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { UserRole } from '../types/session';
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

const user = (role: UserRole) => ({
  publicId: 'usr_1',
  email: 'buyer@example.com',
  role,
  name: null,
  phone: null,
});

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

  it('운영자 · 관리자 계정이면 로그인시키지 않고 관리자 로그인을 알린다', async () => {
    // 서버가 비밀번호를 확인한 뒤 쿠키를 주기 전에 거절한다
    const calls = fakeBackend({
      'POST /api/v1/auth/login': () =>
        apiError(403, 'WRONG_LOGIN_AUDIENCE', { role: 'OPERATOR' }),
    });
    renderLogin();
    fillAndSubmit();

    expect(
      await screen.findByText('운영자 계정이에요.', { exact: false }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('alert'))
        .getByRole('link', { name: '관리자 로그인' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
    expect(useSessionStore.getState().status).not.toBe('authenticated');
    // 맞는 비밀번호였으니 남기지 않는다. 쿠키를 받지 않아 다른 창의 관리자 로그인을 끝낼 로그아웃도 보내지 않는다
    expect(passwordInput().value).toBe('');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/auth/login',
    ]);
    // 이 탭은 고객 쪽으로 로그인을 시도했다
    expect(calls[0]?.headers.get('X-Auth-Audience')).toBe('customer');
    // 다시 로그인할 수 있게 버튼이 풀린다
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '로그인' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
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

describe('LoginForm · 관리자 로그인', () => {
  const login = (role: UserRole) =>
    fakeBackend({
      'POST /api/v1/auth/login': () =>
        json(200, { accessToken: 'token', expiresIn: 900 }),
      'GET /api/v1/me': () => json(200, user(role)),
      'POST /api/v1/auth/logout': () => new Response(null, { status: 204 }),
    });

  it('제목으로 관리자 로그인임을 알리고, 가입 · 소개는 두지 않는다', () => {
    render(<LoginForm audience="backoffice" />);

    expect(
      screen.getAllByRole('heading', { name: '관리자 로그인' }),
    ).toHaveLength(1);
    expect(screen.getByText('관리자 계정으로 로그인하세요')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '회원가입' })).toBeNull();
    expect(screen.queryByText('파일 올리기')).toBeNull();
    // 비밀번호 찾기는 관리자 쪽 재설정 화면으로 간다. 로그인 상태 유지는 고객 로그인과 같다
    expect(
      screen.getByRole('link', { name: '비밀번호 찾기' }).getAttribute('href'),
    ).toBe('/backoffice/password-reset');
    expect(
      screen.getByRole('checkbox', { name: '로그인 상태 유지' }),
    ).toBeTruthy();
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s 계정은 로그인한다',
    async (role) => {
      const calls = login(role);
      render(<LoginForm audience="backoffice" />);
      fillAndSubmit();

      await waitFor(() =>
        expect(useSessionStore.getState().status).toBe('authenticated'),
      );
      expect(useSessionStore.getState().user?.role).toBe(role);
      expect(countCalls(calls, 'POST /api/v1/auth/logout')).toBe(0);
      // 돌아갈 주소가 견적 화면이어도 관리자 로그인은 견적을 가져오지 않는다
      expect(countCalls(calls, 'POST /api/v1/guest-session/claim')).toBe(0);
    },
  );

  it('고객 계정이면 로그인시키지 않고 고객 로그인을 알린다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/login': () =>
        apiError(403, 'WRONG_LOGIN_AUDIENCE', { role: 'CUSTOMER' }),
    });
    render(<LoginForm audience="backoffice" />);
    fillAndSubmit();

    expect(
      await screen.findByText('운영자 계정이 아니에요.', { exact: false }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('alert'))
        .getByRole('link', { name: '고객 로그인' })
        .getAttribute('href'),
    ).toBe('/login');
    expect(useSessionStore.getState().status).not.toBe('authenticated');
    expect(passwordInput().value).toBe('');
    // 쿠키를 받지 않았으니 로그아웃도 보내지 않는다(다른 창의 고객 로그인을 지키려고)
    expect(countCalls(calls, 'POST /api/v1/auth/logout')).toBe(0);
  });

  it('틀린 비밀번호는 고객 로그인과 같은 문구로 알린다', async () => {
    fakeBackend({
      'POST /api/v1/auth/login': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    render(<LoginForm audience="backoffice" />);
    fillAndSubmit();

    expect(
      await screen.findByText('이메일과 비밀번호를 다시 확인해주세요.'),
    ).toBeTruthy();
    expect(passwordInput().value).toBe(TYPED_PASSWORD);
    // 알림 아래 비밀번호 찾기도 관리자 쪽 재설정 화면으로 간다
    expect(
      within(screen.getByRole('alert'))
        .getByRole('link', { name: '비밀번호 찾기' })
        .getAttribute('href'),
    ).toBe('/backoffice/password-reset');
  });
});
