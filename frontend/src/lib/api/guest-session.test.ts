import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, countCalls, fakeBackend } from './test-backend';

// 모듈에 상태(세션을 여는 중인지 · 토큰)가 있어 테스트마다 새로 불러온다
async function load() {
  return import('./index');
}

const noContent = () => new Response(null, { status: 204 });

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('ensureGuestSession', () => {
  it('로그인하지 않았으면 여러 번 불려도 비회원 세션은 한 번만 연다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ensureGuestSession } = await load();

    await Promise.all([ensureGuestSession(), ensureGuestSession()]);
    await ensureGuestSession();

    expect(countCalls(calls, 'POST /api/v1/guest-session')).toBe(1);
    // 쿠키로 보내는 요청이라 CSRF 방지 헤더가 붙는다 (docs/api.md 0장)
    expect(calls[0].headers.get('X-Requested-With')).toBe('XMLHttpRequest');
  });

  it('로그인했으면 열지 않는다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ensureGuestSession, setAccessToken } = await load();
    setAccessToken('token');

    await ensureGuestSession();

    expect(calls).toHaveLength(0);
  });

  it('여는 데 실패하면 다음에 다시 시도한다', async () => {
    let up = false;
    const calls = fakeBackend({
      'POST /api/v1/guest-session': () =>
        up ? noContent() : apiError(429, 'RATE_LIMITED'),
    });
    const { ensureGuestSession } = await load();

    await expect(ensureGuestSession()).rejects.toMatchObject({ status: 429 });
    up = true;
    await ensureGuestSession();

    expect(countCalls(calls, 'POST /api/v1/guest-session')).toBe(2);
  });
});

describe('withGuestSession', () => {
  it('세션이 닫혀 401 GUEST_SESSION_REQUIRED면 세션을 다시 열고 한 번만 다시 보낸다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ApiError, withGuestSession } = await load();
    let attempts = 0;

    const result = await withGuestSession(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new ApiError(401, 'GUEST_SESSION_REQUIRED', '');
      }
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(attempts).toBe(2);
    expect(countCalls(calls, 'POST /api/v1/guest-session')).toBe(2);
  });

  it('동시에 보낸 요청이 함께 401 GUEST_SESSION_REQUIRED면 세션은 한 번만 다시 연다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ApiError, ensureGuestSession, withGuestSession } = await load();
    await ensureGuestSession();
    // 닫힌 세션으로 나간 첫 두 요청은 실패하고, 다시 연 뒤에는 성공한다
    let attempts = 0;
    const upload = async () => {
      attempts += 1;
      if (attempts <= 2) throw new ApiError(401, 'GUEST_SESSION_REQUIRED', '');
      return 'ok';
    };

    await expect(
      Promise.all([withGuestSession(upload), withGuestSession(upload)]),
    ).resolves.toEqual(['ok', 'ok']);
    // 처음 1번 + 다시 열기 1번
    expect(countCalls(calls, 'POST /api/v1/guest-session')).toBe(2);
  });

  it('로그인으로 세션을 비우면 다음 비회원 요청 때 다시 연다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ensureGuestSession, resetGuestSession } = await load();

    await ensureGuestSession();
    resetGuestSession();
    await ensureGuestSession();

    expect(countCalls(calls, 'POST /api/v1/guest-session')).toBe(2);
  });

  it('다른 오류는 그대로 던진다', async () => {
    fakeBackend({ 'POST /api/v1/guest-session': noContent });
    const { ApiError, withGuestSession } = await load();

    await expect(
      withGuestSession(async () => {
        throw new ApiError(413, 'FILE_TOO_LARGE', '');
      }),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });
});
