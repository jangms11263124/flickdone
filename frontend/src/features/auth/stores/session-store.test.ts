import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { SessionUser } from '../types/session';

const me: SessionUser = {
  publicId: 'usr_1',
  email: 'test@example.com',
  role: 'CUSTOMER',
  name: null,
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

/** 탭 저장소(sessionStorage) 흉내. node 환경이라 테스트마다 붙인다 */
function stubTabStorage() {
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  return items;
}

const PENDING_CLAIM = 'flickdone:pending-claim';
const FAILED_CLAIM = 'flickdone:failed-claim';

/** 앞 사람이 이 탭에 남긴 기록(말로 만들기 글 · 해석 · 파일 id · 이름 등)과 이 서비스 것이 아닌 키 */
function leaveRecords(tab: Map<string, string>) {
  tab.set('flickdone:model-jobs:new', '{"versions":[{"jobId":"job_1"}]}');
  tab.set('flickdone:model-jobs:Q-1:model', '{"fileId":"f_1","name":"고양이"}');
  tab.set('flickdone:login-email', 'test@example.com');
  tab.set('other-app:key', 'keep');
}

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

  it('로그인 직후 가져오지 못한 견적이 남아 있으면 로그인 상태로 바꾸기 전에 가져온다', async () => {
    const tab = stubTabStorage();
    tab.set(PENDING_CLAIM, 'Q-1');
    let claimUp = false;
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'token', expiresIn: 900 }),
      'POST /api/v1/guest-session/claim': () =>
        claimUp
          ? json(200, { quoteNos: ['Q-1'] })
          : apiError(503, 'INTERNAL_ERROR'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { restoreSession, status } = await load();

    // 아직 실패하면 로그인 상태로 두지 않는다(로그인 화면이 그 견적으로 옮겨 가 404를 보지 않게)
    await expect(restoreSession()).rejects.toMatchObject({ status: 503 });
    expect(status()).toBe('loading');
    expect(countCalls(calls, 'GET /api/v1/me')).toBe(0);
    expect(tab.get(PENDING_CLAIM)).toBe('Q-1');

    claimUp = true;
    await restoreSession();
    expect(status()).toBe('authenticated');
    expect(tab.has(PENDING_CLAIM)).toBe(false);
  });

  it('남은 견적 가져오기가 계속 서버 오류면 세 번째에 포기하고 로그인한다(탭이 빈 화면에 머물지 않게)', async () => {
    const tab = stubTabStorage();
    tab.set(PENDING_CLAIM, 'Q-1');
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'token', expiresIn: 900 }),
      'POST /api/v1/guest-session/claim': () => apiError(500, 'INTERNAL_ERROR'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { restoreSession, status, failedClaimQuoteNo } = await load();

    await expect(restoreSession()).rejects.toMatchObject({ status: 500 });
    await expect(restoreSession()).rejects.toMatchObject({ status: 500 });
    await restoreSession();

    expect(status()).toBe('authenticated');
    expect(tab.has(PENDING_CLAIM)).toBe(false);
    expect(countCalls(calls, 'POST /api/v1/guest-session/claim')).toBe(3);
    // 포기한 견적은 기억해 두어 그 견적 화면이 "다시 가져오기"를 보이게 한다
    expect(failedClaimQuoteNo()).toBe('Q-1');
  });

  it('포기한 견적을 직접 다시 가져오면 옮겼는지 알려 주고 기록을 지운다(연결 · 서버 오류면 남긴다)', async () => {
    const tab = stubTabStorage();
    tab.set(FAILED_CLAIM, 'Q-1');
    let reply = () => apiError(503, 'INTERNAL_ERROR');
    fakeBackend({ 'POST /api/v1/guest-session/claim': () => reply() });
    const { retryFailedClaim, failedClaimQuoteNo } = await load();

    await expect(retryFailedClaim('Q-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(failedClaimQuoteNo()).toBe('Q-1');

    reply = () => json(200, { quoteNos: ['Q-1'] });
    await expect(retryFailedClaim('Q-1')).resolves.toBe(true);
    expect(failedClaimQuoteNo()).toBeNull();

    tab.set(FAILED_CLAIM, 'Q-1');
    reply = () => apiError(409, 'GUEST_SESSION_NOT_CLAIMABLE');
    await expect(retryFailedClaim('Q-1')).resolves.toBe(false);
    expect(failedClaimQuoteNo()).toBeNull();
  });

  it('로그인이 끝났으면(refresh 401) 남은 견적 번호를 지운다', async () => {
    const tab = stubTabStorage();
    tab.set(PENDING_CLAIM, 'Q-1');
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { restoreSession, status } = await load();
    await restoreSession();

    expect(status()).toBe('guest');
    expect(tab.has(PENDING_CLAIM)).toBe(false);
    expect(countCalls(calls, 'POST /api/v1/guest-session/claim')).toBe(0);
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

  it('가져오기가 서버 · 연결 오류면 로그인을 끝내지 않고 오류를 던지고, 새로고침 뒤 다시 가져오게 남긴다', async () => {
    const tab = stubTabStorage();
    const calls = fakeBackend({
      'POST /api/v1/guest-session/claim': () => apiError(503, 'INTERNAL_ERROR'),
      'GET /api/v1/me': () => json(200, me),
    });
    const { startSession, status, getAccessToken } = await load();
    await expect(startSession('login-token', 'Q-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(countCalls(calls, 'GET /api/v1/me')).toBe(0);
    expect(status()).not.toBe('authenticated');
    expect(getAccessToken()).toBeNull();
    expect(tab.get(PENDING_CLAIM)).toBe('Q-1');
  });

  it('가져올 견적 없이 로그인하면 이 탭에 남아 있던 앞 사람의 견적 번호를 지운다', async () => {
    const tab = stubTabStorage();
    tab.set(PENDING_CLAIM, 'Q-OLD');
    const calls = fakeBackend({ 'GET /api/v1/me': () => json(200, me) });
    const { startSession, status } = await load();
    await startSession('login-token');

    expect(status()).toBe('authenticated');
    expect(tab.has(PENDING_CLAIM)).toBe(false);
    expect(countCalls(calls, 'POST /api/v1/guest-session/claim')).toBe(0);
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

/** 손으로 끝낼 수 있는 응답. 앞 쪽 되살리기가 늦게 끝나는 경우를 만든다 */
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('고객 · 관리자 로그인 쪽 (X-Auth-Audience)', () => {
  const staff: SessionUser = { ...me, role: 'ADMIN' };

  it('처음에는 고객 쪽으로 되살리고, 관리자 쪽으로 넘어가면 loading으로 돌린 뒤 관리자 쿠키로 다시 되살린다', async () => {
    let refreshed = 0;
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': (call) => {
        refreshed += 1;
        return call.headers.get('X-Auth-Audience') === 'backoffice'
          ? json(200, { accessToken: 'staff-token', expiresIn: 900 })
          : apiError(401, 'UNAUTHORIZED');
      },
      'GET /api/v1/me': () => json(200, staff),
    });
    const {
      restoreSession,
      switchSessionAudience,
      status,
      getAccessToken,
      useSessionStore,
    } = await load();

    await restoreSession();
    expect(status()).toBe('guest');
    expect(calls[0]?.headers.get('X-Auth-Audience')).toBe('customer');

    expect(switchSessionAudience('backoffice')).toBe(true);
    expect(status()).toBe('loading');
    expect(getAccessToken()).toBeNull();

    await restoreSession();
    expect(refreshed).toBe(2);
    expect(calls.at(-1)?.headers.get('X-Auth-Audience')).toBe('backoffice');
    expect(status()).toBe('authenticated');
    expect(useSessionStore.getState().user?.role).toBe('ADMIN');
    expect(getAccessToken()).toBe('staff-token');
  });

  it('고객 쪽 refresh가 관리자 쪽 로그인보다 늦게 끝나도 관리자 로그인을 지우지 않는다 (MR !451 리뷰 P3)', async () => {
    const customerRefresh = deferred();
    fakeBackend({
      'POST /api/v1/auth/refresh': (call) =>
        call.headers.get('X-Auth-Audience') === 'backoffice'
          ? json(200, { accessToken: 'staff-token', expiresIn: 900 })
          : customerRefresh.promise,
      'GET /api/v1/me': () => json(200, staff),
    });
    const {
      restoreSession,
      switchSessionAudience,
      status,
      getAccessToken,
      useSessionStore,
    } = await load();

    const stale = restoreSession(); // 고객 쪽 refresh가 아직 끝나지 않음
    switchSessionAudience('backoffice');
    await restoreSession();
    expect(status()).toBe('authenticated');

    customerRefresh.resolve(apiError(401, 'UNAUTHORIZED'));
    await stale;

    expect(status()).toBe('authenticated');
    expect(useSessionStore.getState().user?.role).toBe('ADMIN');
    expect(getAccessToken()).toBe('staff-token');
  });

  it('고객 쪽 /me가 관리자 쪽 로그인보다 늦게 끝나도 화면의 사용자를 고객으로 덮지 않는다 (MR !451 리뷰 P3)', async () => {
    const customerMe = deferred();
    fakeBackend({
      'POST /api/v1/auth/refresh': (call) =>
        json(200, {
          accessToken:
            call.headers.get('X-Auth-Audience') === 'backoffice'
              ? 'staff-token'
              : 'customer-token',
          expiresIn: 900,
        }),
      'GET /api/v1/me': (call) =>
        call.headers.get('Authorization') === 'Bearer staff-token'
          ? json(200, staff)
          : customerMe.promise,
    });
    const {
      restoreSession,
      switchSessionAudience,
      status,
      getAccessToken,
      useSessionStore,
    } = await load();

    const stale = restoreSession();
    // 고객 쪽 /me를 보낼 때까지 기다린다
    await vi.waitFor(() => expect(getAccessToken()).toBe('customer-token'));
    switchSessionAudience('backoffice');
    await restoreSession();
    expect(useSessionStore.getState().user?.role).toBe('ADMIN');

    customerMe.resolve(json(200, me));
    await stale;

    expect(status()).toBe('authenticated');
    expect(useSessionStore.getState().user?.role).toBe('ADMIN');
    expect(getAccessToken()).toBe('staff-token');
  });

  it('앞 쪽 되살리기가 늦게 실패해도 새 쪽 되살리기를 지우지 않고 오류도 던지지 않는다', async () => {
    const customerRefresh = deferred();
    const calls = fakeBackend({
      'POST /api/v1/auth/refresh': (call) =>
        call.headers.get('X-Auth-Audience') === 'backoffice'
          ? json(200, { accessToken: 'staff-token', expiresIn: 900 })
          : customerRefresh.promise,
      'GET /api/v1/me': () => json(200, staff),
    });
    const { restoreSession, switchSessionAudience, status } = await load();

    const stale = restoreSession();
    switchSessionAudience('backoffice');
    const current = restoreSession();
    customerRefresh.resolve(apiError(503, 'INTERNAL_ERROR'));
    await expect(stale).resolves.toBeUndefined();
    await current;
    // 새 쪽 되살리기는 한 번만 갔고, 다시 불러도 끝난 결과를 그대로 쓴다
    await restoreSession();
    expect(
      calls.filter(
        (c) =>
          c.path === '/api/v1/auth/refresh' &&
          c.headers.get('X-Auth-Audience') === 'backoffice',
      ),
    ).toHaveLength(1);
    expect(status()).toBe('authenticated');
  });

  it('같은 쪽으로 다시 부르면 아무것도 바꾸지 않는다', async () => {
    const { switchSessionAudience, startSession, status } = await signedIn(() =>
      json(204),
    );
    await startSession('token');
    expect(switchSessionAudience('customer')).toBe(false);
    expect(status()).toBe('authenticated');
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

  it('로그아웃하면 이 탭 저장소의 flickdone: 기록을 모두 지우고 다른 키는 둔다', async () => {
    const tab = stubTabStorage();
    const { signOut } = await signedIn(() => json(204));
    leaveRecords(tab);

    await signOut();

    expect([...tab.keys()]).toEqual(['other-app:key']);
  });

  it('leave를 주면 떠나기 전에 기록을 지운다', async () => {
    const tab = stubTabStorage();
    const { signOut } = await signedIn(() => json(204));
    leaveRecords(tab);
    const leave = vi.fn(() => {
      expect([...tab.keys()]).toEqual(['other-app:key']);
    });

    await signOut(leave);

    expect(leave).toHaveBeenCalledOnce();
  });

  it('서버 요청이 실패해 로그인이 남으면 기록도 둔다', async () => {
    const tab = stubTabStorage();
    const { signOut } = await signedIn(() => apiError(500, 'INTERNAL_ERROR'));
    leaveRecords(tab);

    await expect(signOut()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });

    expect(tab.has('flickdone:model-jobs:new')).toBe(true);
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

describe('endWithdrawnSession', () => {
  it('로그아웃 요청 없이(서버가 이미 쿠키를 지움) 토큰만 지우고 화면 상태는 둔 채 떠난다', async () => {
    const { endWithdrawnSession, status, getAccessToken } = await signedIn(() =>
      json(204),
    );
    const calls = fakeBackend({});
    const leave = vi.fn(() => {
      expect(getAccessToken()).toBeNull();
    });
    endWithdrawnSession(leave);
    expect(leave).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(0);
    // 비회원으로 먼저 바꾸면 내 정보 화면이 /login?next=로 보내 홈 이동과 겹친다
    expect(status()).toBe('authenticated');
  });

  it('탈퇴한 뒤에도 이 탭 저장소의 flickdone: 기록을 지운다', async () => {
    const tab = stubTabStorage();
    const { endWithdrawnSession } = await signedIn(() => json(204));
    leaveRecords(tab);

    endWithdrawnSession(vi.fn());

    expect([...tab.keys()]).toEqual(['other-app:key']);
  });
});

describe('쓰는 도중 로그인이 끝남', () => {
  it('회원으로 쓰던 탭에서 로그인이 폐기되면(GET /me · refresh 401) 비회원으로 바꾸고 기록을 지운다', async () => {
    const tab = stubTabStorage();
    const { recheckSession, status } = await signedIn(() => json(204));
    leaveRecords(tab);
    fakeBackend({
      'GET /api/v1/me': () => apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });

    await recheckSession();

    expect(status()).toBe('guest');
    expect([...tab.keys()]).toEqual(['other-app:key']);
  });

  it('로그인했던 탭을 만료 뒤 새로고침해 되살리기가 401로 끝나도 앞 회원의 기록을 지운다', async () => {
    const tab = stubTabStorage();
    await signedIn(() => json(204));
    expect(tab.get('flickdone:member:customer')).toBe('1');
    leaveRecords(tab);

    // 새로고침: 모듈을 새로 불러오고 탭 저장소는 그대로다
    vi.resetModules();
    fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { restoreSession, status } = await load();
    await restoreSession();

    expect(status()).toBe('guest');
    expect([...tab.keys()]).toEqual(['other-app:key']);
  });

  it('앱을 열 때 로그인이 없던 비회원 탭은 비회원이 쓰던 기록(첫 화면 말로 만들기 등)을 둔다', async () => {
    const tab = stubTabStorage();
    leaveRecords(tab);
    fakeBackend({
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { restoreSession, status } = await load();

    await restoreSession();

    expect(status()).toBe('guest');
    expect(tab.has('flickdone:model-jobs:new')).toBe(true);
  });
});

describe('updateSessionUser · refreshSessionUser', () => {
  it('고친 내 정보로 화면의 사용자를 바꾸고, 다른 계정 응답은 두지 않는다', async () => {
    const { updateSessionUser, useSessionStore } = await signedIn(() =>
      json(204),
    );
    updateSessionUser({ ...me, name: '김오리' });
    expect(useSessionStore.getState().user?.name).toBe('김오리');
    updateSessionUser({ ...me, publicId: 'usr_2', name: '다른 사람' });
    expect(useSessionStore.getState().user?.name).toBe('김오리');
  });

  it('다시 받은 GET /me로 맞추되, 기다리는 동안 저장한 정보는 앞 응답으로 덮지 않는다', async () => {
    const { refreshSessionUser, updateSessionUser, useSessionStore } =
      await signedIn(() => json(204));
    const held: { answer?: (response: Response) => void } = {};
    fakeBackend({
      'GET /api/v1/me': () =>
        new Promise<Response>((resolve) => {
          held.answer = resolve;
        }),
    });
    const refreshing = refreshSessionUser();
    await vi.waitFor(() => expect(held.answer).toBeDefined());
    updateSessionUser({ ...me, name: '방금 저장' });
    held.answer?.(json(200, { ...me, name: '예전 이름' }));
    await refreshing;
    expect(useSessionStore.getState().user?.name).toBe('방금 저장');

    fakeBackend({
      'GET /api/v1/me': () => json(200, { ...me, phone: '010-1111-2222' }),
    });
    await refreshSessionUser();
    expect(useSessionStore.getState().user?.phone).toBe('010-1111-2222');
  });

  it('다시 받기가 실패하면 보이던 정보를 둔다', async () => {
    const { refreshSessionUser, useSessionStore } = await signedIn(() =>
      json(204),
    );
    fakeBackend({
      'GET /api/v1/me': () => apiError(500, 'INTERNAL_ERROR'),
    });
    await refreshSessionUser();
    expect(useSessionStore.getState()).toMatchObject({
      status: 'authenticated',
      user: me,
    });
  });
});
