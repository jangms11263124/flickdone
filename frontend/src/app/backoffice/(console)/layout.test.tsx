// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { SessionUser } from '@/features/auth/types/session';

const nav = vi.hoisted(() => ({
  pathname: '/backoffice/ops/reviews',
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => nav.pathname,
}));

const account = (role: SessionUser['role']): SessionUser => ({
  publicId: `usr_${role.toLowerCase()}`,
  email: `${role.toLowerCase()}@example.test`,
  role,
  name: null,
  phone: null,
});

const routes = [
  '/backoffice/ops/reviews',
  '/backoffice/ops/orders',
  '/backoffice/ops/dashboard',
  '/backoffice/admin/masters',
  '/backoffice/admin/pricing-policies',
  '/backoffice/admin/review-rules',
  '/backoffice/admin/users',
] as const;

async function load() {
  const [layout, users, bootstrap, store, api] = await Promise.all([
    import('./layout'),
    import('./admin/users/layout'),
    import('@/features/auth/components/session-bootstrap'),
    import('@/features/auth/stores/session-store'),
    import('@/lib/api'),
  ]);
  return {
    BackofficeLayout: layout.default,
    UsersLayout: users.default,
    ...bootstrap,
    ...store,
    ...api,
  };
}

let subject: Awaited<ReturnType<typeof load>>;

beforeEach(async () => {
  vi.resetModules();
  nav.pathname = '/backoffice/ops/reviews';
  globalThis.history.replaceState(null, '', '/backoffice/ops/reviews');
  globalThis.sessionStorage.clear();
  subject = await load();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function open(path: string, bootstrap = false) {
  nav.pathname = path;
  globalThis.history.replaceState(null, '', path);
  const { BackofficeLayout, UsersLayout, SessionBootstrap } = subject;
  const content = <p>보호된 본문</p>;
  const params = Promise.resolve({});
  return render(
    <>
      {bootstrap && <SessionBootstrap />}
      <BackofficeLayout params={params}>
        {path.startsWith('/backoffice/admin/users') ? (
          <UsersLayout params={params}>{content}</UsersLayout>
        ) : (
          content
        )}
      </BackofficeLayout>
    </>,
  );
}

describe('백오피스 직접 주소 접근', () => {
  it.each(routes)(
    '%s: 세션 복원 중에는 메뉴·본문·리다이렉트를 보류한다',
    (path) => {
      open(path);
      expect(screen.queryByText('보호된 본문')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(nav.replace).not.toHaveBeenCalled();
    },
  );

  it.each(routes)(
    '%s: 비회원은 원래 주소를 보존해 로그인으로 보낸다',
    (path) => {
      const requested = `${path}?page=2&status=OPEN`;
      subject.useSessionStore.setState({ status: 'guest', user: null });
      open(requested);
      expect(screen.queryByText('보호된 본문')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(nav.replace).toHaveBeenCalledExactlyOnceWith(
        `/backoffice/login?next=${encodeURIComponent(requested)}`,
      );
    },
  );

  it.each(routes)('%s: 고객은 고객 첫 화면으로 보낸다', (path) => {
    subject.useSessionStore.setState({
      status: 'authenticated',
      user: account('CUSTOMER'),
    });
    open(path);
    expect(screen.queryByText('보호된 본문')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith('/quote/new');
  });

  it.each(routes)('%s: 운영자는 업무·정책 조회만 허용한다', (path) => {
    subject.useSessionStore.setState({
      status: 'authenticated',
      user: account('OPERATOR'),
    });
    open(path);
    expect(screen.queryByRole('link', { name: '사용자 · 역할' })).toBeNull();
    if (path === '/backoffice/admin/users') {
      expect(screen.queryByText('보호된 본문')).toBeNull();
      expect(nav.replace).toHaveBeenCalledExactlyOnceWith(
        '/backoffice/ops/reviews',
      );
    } else {
      expect(screen.getByText('보호된 본문')).toBeTruthy();
      expect(nav.replace).not.toHaveBeenCalled();
    }
  });

  it.each(routes)(
    '%s: 관리자는 사용자 관리를 포함해 접근할 수 있다',
    (path) => {
      subject.useSessionStore.setState({
        status: 'authenticated',
        user: account('ADMIN'),
      });
      open(path);
      expect(screen.getByText('보호된 본문')).toBeTruthy();
      expect(screen.getByRole('link', { name: '사용자 · 역할' })).toBeTruthy();
      expect(nav.replace).not.toHaveBeenCalled();
    },
  );

  it('사용자 관리에 머무는 중 관리자 권한이 사라지면 본문과 메뉴를 즉시 숨긴다', () => {
    subject.useSessionStore.setState({
      status: 'authenticated',
      user: account('ADMIN'),
    });
    open('/backoffice/admin/users');
    act(() => {
      subject.useSessionStore.setState({ user: account('OPERATOR') });
    });
    expect(screen.queryByText('보호된 본문')).toBeNull();
    expect(screen.queryByRole('link', { name: '사용자 · 역할' })).toBeNull();
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith(
      '/backoffice/ops/reviews',
    );
  });
});

describe('공통 세션 복원·API와 백오피스 연결', () => {
  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s: refresh와 GET /me가 끝나야 본문·역할별 메뉴를 표시한다',
    async (role) => {
      let finishMe: (response: Response) => void = () => {};
      const calls = fakeBackend({
        'POST /api/v1/auth/refresh': () =>
          json(200, { accessToken: 'restored', expiresIn: 900 }),
        'GET /api/v1/me': () =>
          new Promise<Response>((resolve) => {
            finishMe = resolve;
          }),
      });
      open('/backoffice/admin/pricing-policies', true);
      await waitFor(() => expect(countCalls(calls, 'GET /api/v1/me')).toBe(1));
      expect(screen.queryByText('보호된 본문')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();

      await act(async () => finishMe(json(200, account(role))));
      await screen.findByText('보호된 본문');
      expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(1);
      expect(calls[1].headers.get('Authorization')).toBe('Bearer restored');
      expect(
        Boolean(screen.queryByRole('link', { name: '사용자 · 역할' })),
      ).toBe(role === 'ADMIN');
      expect(nav.replace).not.toHaveBeenCalled();
    },
  );

  it('복원 중 refresh 401이면 메뉴를 보이지 않고 로그인으로 보낸다', async () => {
    fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    open('/backoffice/ops/orders?page=3', true);
    await waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith(
        '/backoffice/login?next=%2Fbackoffice%2Fops%2Forders%3Fpage%3D3',
      ),
    );
    expect(screen.queryByText('보호된 본문')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('사용 중 401을 갱신해도 거부되면 세션과 본문을 지우고 로그인으로 보낸다', async () => {
    fakeBackend({
      'GET /api/v1/admin/policy': () => apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    subject.setAccessToken('expired');
    subject.useSessionStore.setState({
      status: 'authenticated',
      user: account('OPERATOR'),
    });
    open('/backoffice/admin/masters');
    await act(async () => {
      await expect(subject.apiRequest('/admin/policy')).rejects.toMatchObject({
        status: 401,
      });
    });
    expect(subject.getAccessToken()).toBeNull();
    expect(screen.queryByText('보호된 본문')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith(
      '/backoffice/login?next=%2Fbackoffice%2Fadmin%2Fmasters',
    );
  });

  it('복원 서버 오류는 권한을 추측하지 않고 재시도 성공 뒤 화면을 표시한다', async () => {
    fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(503, 'INTERNAL_ERROR'),
    });
    open('/backoffice/ops/reviews');
    await act(async () => {
      await expect(subject.restoreSession()).rejects.toMatchObject({
        status: 503,
      });
    });
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText('보호된 본문')).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
    fakeBackend({
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'retry', expiresIn: 900 }),
      'GET /api/v1/me': () => json(200, account('OPERATOR')),
    });
    await act(async () => subject.restoreSession());
    expect(screen.getByText('보호된 본문')).toBeTruthy();
  });
});
