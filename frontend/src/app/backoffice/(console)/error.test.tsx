// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  setAccessToken,
} from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import BackofficeError from './error';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const operator: SessionUser = {
  publicId: 'usr_operator',
  email: 'operator@example.test',
  role: 'OPERATOR',
  name: null,
  phone: null,
};

beforeEach(() => {
  globalThis.history.replaceState(null, '', '/backoffice/admin/masters?page=2');
  useSessionStore.setState({ status: 'authenticated', user: operator });
  setAccessToken('operator-session');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setAccessToken(null);
  useSessionStore.setState({ status: 'loading', user: null });
});

describe('백오피스 인증·권한 오류', () => {
  it('세션 만료 401은 필터를 보존해 로그인으로 보낸다', () => {
    useSessionStore.setState({ status: 'guest', user: null });
    const reset = vi.fn();
    render(
      <BackofficeError
        error={new ApiError(401, 'UNAUTHORIZED', 'internal')}
        reset={reset}
      />,
    );
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      '/backoffice/login?next=%2Fbackoffice%2Fadmin%2Fmasters%3Fpage%3D2',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reset).not.toHaveBeenCalled();
  });

  it('refresh 성공 후 재요청만 401이면 로그인 왕복 없이 재시도를 제공한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/admin/policy': () => apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'renewed', expiresIn: 900 }),
    });
    const error = await apiRequest('/admin/policy').catch(
      (cause: unknown) => cause,
    );
    if (!(error instanceof ApiError)) throw new Error('ApiError가 필요합니다');
    const reset = vi.fn();
    render(<BackofficeError error={error} reset={reset} />);
    expect(screen.getByRole('alert').textContent).toContain(
      '로그인 상태를 확인하지 못했어요',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reset).toHaveBeenCalledOnce();
    expect(countCalls(calls, 'GET /api/v1/admin/policy')).toBe(2);
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(1);
    expect(router.replace).not.toHaveBeenCalled();
    expect(useSessionStore.getState().status).toBe('authenticated');
  });

  it('정책 수정 403은 세션을 유지하고 권한 안내·첫 화면 이동을 제공한다', async () => {
    const calls = fakeBackend({
      'PATCH /api/v1/admin/policy': () => apiError(403, 'FORBIDDEN'),
    });
    const error = await apiRequest('/admin/policy', {
      method: 'PATCH',
      body: {},
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiError);
    if (!(error instanceof ApiError)) throw new Error('ApiError가 필요합니다');

    const reset = vi.fn();
    render(<BackofficeError error={error} reset={reset} />);
    expect(screen.getByRole('alert').textContent).toContain(
      '접근 권한이 없어요',
    );
    expect(
      screen.getByRole('link', { name: '첫 화면으로' }).getAttribute('href'),
    ).toBe('/backoffice/ops/reviews');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(0);
    expect(countCalls(calls, 'PATCH /api/v1/admin/policy')).toBe(1);
    expect(useSessionStore.getState().user).toEqual(operator);
    expect(useSessionStore.getState().status).toBe('authenticated');
    expect(getAccessToken()).toBe('operator-session');
    expect(router.replace).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it('권한 오류가 아니면 내부 오류 내용을 숨기고 다시 시도할 수 있다', () => {
    const reset = vi.fn();
    render(<BackofficeError error={new Error('내부 정보')} reset={reset} />);
    expect(screen.getByRole('alert').textContent).toContain(
      '화면을 불러오지 못했어요',
    );
    expect(screen.queryByText('내부 정보')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reset).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
