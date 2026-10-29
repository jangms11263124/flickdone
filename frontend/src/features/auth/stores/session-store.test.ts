import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';

const me = {
  publicId: 'usr_1',
  email: 'test@example.com',
  role: 'CUSTOMER',
  name: null,
  companyName: null,
  phone: null,
};

// 모듈에 상태(토큰·복원 중 여부)가 있어 테스트마다 새로 불러온다
async function load() {
  const store = await import('./session-store');
  const api = await import('@/lib/api');
  return {
    ...store,
    ...api,
    status: () => store.useSessionStore.getState().status,
  };
}

// 로그인된 상태로 시작한다. logout은 POST /auth/logout 응답
async function signedIn(logout: () => Response) {
  fakeBackend({
    'GET /api/v1/me': () => json(200, me),
    'POST /api/v1/auth/logout': logout,
  });
  const loaded = await load();
  await loaded.startSession('token');
  return loaded;
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('restoreSession', () => {
  it('refresh 401(비회원)이면 guest', async () => {
    fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { restoreSession, status } = await load();
    await restoreSession();
    expect(status()).toBe('guest');
  });

  it('네트워크·서버 오류면 loading으로 두고, 다시 부르면 다시 시도한다', async () => {
    let up = false;
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': () =>
        up
          ? json(200, { accessToken: 'token', expiresIn: 900 })
          : apiError(503, 'INTERNAL_ERROR'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { restoreSession, status, useSessionStore } = await load();
    await expect(restoreSession()).rejects.toMatchObject({ status: 503 });
    expect(status()).toBe('loading');

    up = true;
    await restoreSession();
    expect(status()).toBe('authenticated');
    expect(useSessionStore.getState().user?.role).toBe('CUSTOMER');
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(2);
  });
});

describe('startSession', () => {
  it('복원의 refresh가 로그인보다 늦게 401로 끝나도 방금 한 로그인을 지우지 않는다', async () => {
    let finishRefresh = () => {};
    fakeBackend({
      'POST /api/v1/auth/refresh': () =>
        new Promise<Response>((resolve) => {
          finishRefresh = () => resolve(apiError(401, 'UNAUTHORIZED'));
        }),
      'GET /api/v1/me': () => json(200, me),
    });
    const { restoreSession, startSession, status, getAccessToken } =
      await load();
    const restoring = restoreSession();
    await startSession('login-token');
    finishRefresh();
    await restoring;
    expect(status()).toBe('authenticated');
    expect(getAccessToken()).toBe('login-token');
  });

  it('돌아갈 견적이 있으면 로그인 상태로 바꾸기 전에 그 견적을 계정으로 가져온다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/guest-session/claim': () =>
        json(200, { quoteNos: ['Q-1'] }),
      'GET /api/v1/me': () => json(200, me),
    });
    const { startSession, status } = await load();
    await startSession('login-token', 'Q-1');

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/guest-session/claim',
      'GET /api/v1/me',
    ]);
    expect(calls[0].body).toEqual({ quoteNo: 'Q-1' });
    expect(calls[0].headers.get('Authorization')).toBe('Bearer login-token');
    expect(status()).toBe('authenticated');
  });

  it('가져올 견적이 없으면(404 · 409) 그냥 로그인한다', async () => {
    fakeBackend({
      'POST /api/v1/guest-session/claim': () =>
        apiError(409, 'GUEST_SESSION_NOT_CLAIMABLE'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { startSession, status } = await load();
    await startSession('login-token', 'Q-1');
    expect(status()).toBe('authenticated');
  });

  it('가져오기가 서버 · 연결 오류면 로그인을 끝내지 않고 오류를 던진다(넘어가면 돌아간 견적이 404가 된다)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/guest-session/claim': () =>
        apiError(503, 'INTERNAL_ERROR'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { startSession, status, getAccessToken } = await load();
    await expect(startSession('login-token', 'Q-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(countCalls(calls, 'GET /api/v1/me')).toBe(0);
    expect(status()).not.toBe('authenticated');
    expect(getAccessToken()).toBeNull();
  });

  it('내 정보를 받지 못하면 토큰을 남기지 않고 오류를 던진다', async () => {
    fakeBackend({ 'GET /api/v1/me': () => apiError(503, 'INTERNAL_ERROR') });
    const { startSession, status, getAccessToken } = await load();
    await expect(startSession('login-token')).rejects.toMatchObject({
      status: 503,
    });
    expect(status()).not.toBe('authenticated');
    expect(getAccessToken()).toBeNull();
  });
});

describe('signOut', () => {
  it('서버가 쿠키를 지우면 guest, 토큰도 지운다', async () => {
    const { signOut, status, getAccessToken } = await signedIn(() => json(204));
    await signOut();
    expect(status()).toBe('guest');
    expect(getAccessToken()).toBeNull();
  });

  it('서버 요청이 실패하면 로그인 상태를 그대로 두고 오류를 던진다', async () => {
    const { signOut, status, getAccessToken } = await signedIn(() =>
      apiError(500, 'INTERNAL_ERROR'),
    );
    await expect(signOut()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(status()).toBe('authenticated');
    expect(getAccessToken()).toBe('token');
  });

  it('leave를 주면 화면 상태는 그대로 두고 토큰만 지운 뒤 leave를 부른다', async () => {
    const { signOut, status, getAccessToken } = await signedIn(() => json(204));
    const leave = vi.fn(() => {
      expect(getAccessToken()).toBeNull();
    });
    await signOut(leave);
    expect(leave).toHaveBeenCalledOnce();
    expect(status()).toBe('authenticated');
  });

  it('leave를 줘도 서버 요청이 실패하면 떠나지 않는다', async () => {
    const { signOut, getAccessToken } = await signedIn(() =>
      apiError(500, 'INTERNAL_ERROR'),
    );
    const leave = vi.fn();
    await expect(signOut(leave)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(leave).not.toHaveBeenCalled();
    expect(getAccessToken()).toBe('token');
  });
});
