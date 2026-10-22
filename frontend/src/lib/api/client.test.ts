import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE,
  apiRequest,
  getAccessToken,
  onSessionExpired,
  setAccessToken,
} from './index';
import { apiError, countCalls, fakeBackend, json } from './test-backend';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** /orders는 'Bearer new'만 통과, refresh는 'new'를 준다 */
function expiredTokenBackend(
  refresh: () => Response = () =>
    json(200, { accessToken: 'new', expiresIn: 900 }),
) {
  return fakeBackend({
    'GET /api/v1/orders': (call) =>
      call.headers.get('Authorization') === 'Bearer new'
        ? json(200, { items: [], page: 1, size: 20, total: 0 })
        : apiError(401, 'UNAUTHORIZED'),
    'POST /api/v1/auth/refresh': async () => {
      await delay(20); // 동시 요청이 겹치도록
      return refresh();
    },
  });
}

beforeEach(() => setAccessToken(null));
afterEach(() => vi.unstubAllGlobals());

describe('apiRequest 응답 처리', () => {
  it('성공 본문은 감싸지 않고 그대로, 같은 출처·X-Requested-With로 보낸다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/me': () =>
        json(200, { publicId: 'usr_1', role: 'CUSTOMER' }),
    });
    setAccessToken('token');
    await expect(apiRequest('/me')).resolves.toEqual({
      publicId: 'usr_1',
      role: 'CUSTOMER',
    });
    expect(calls[0]?.headers.get('X-Requested-With')).toBe('XMLHttpRequest');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(calls[0]?.credentials).toBe('same-origin');
  });

  it('204는 undefined', async () => {
    fakeBackend({ 'POST /api/v1/auth/logout': () => json(204) });
    await expect(
      apiRequest('/auth/logout', { method: 'POST', auth: false }),
    ).resolves.toBeUndefined();
  });

  it('실패는 { error } 형식으로 ApiError를 던진다', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(410, {
          error: {
            code: 'QUOTE_EXPIRED',
            message: '만료',
            details: { quoteNo: 'Q-1' },
          },
        }),
    });
    const error = await apiRequest('/quotes/Q-1', { auth: false }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 410,
      code: 'QUOTE_EXPIRED',
      message: '만료',
      details: { quoteNo: 'Q-1' },
    });
  });

  it('에러 형식이 아닌 실패(502 HTML)는 UNEXPECTED_RESPONSE', async () => {
    fakeBackend({
      'GET /api/v1/health': () =>
        new Response('<html>Bad Gateway</html>', { status: 502 }),
    });
    await expect(apiRequest('/health', { auth: false })).rejects.toMatchObject({
      status: 502,
      code: UNEXPECTED_RESPONSE,
    });
  });

  it('서버에 닿지 못하면 NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    await expect(apiRequest('/health', { auth: false })).rejects.toMatchObject({
      status: 0,
      code: NETWORK_ERROR,
    });
  });

  it('쿼리(null·undefined 제외)·JSON 본문·멱등성 키를 보낸다', async () => {
    const calls = fakeBackend({ 'POST /api/v1/orders': () => json(201, {}) });
    await apiRequest('/orders', {
      method: 'POST',
      auth: false,
      query: { page: 2, status: undefined, q: null },
      body: { quoteNo: 'Q-1' },
      idempotencyKey: 'key-1',
    });
    expect(calls[0]?.path).toBe('/api/v1/orders?page=2');
    expect(calls[0]?.body).toEqual({ quoteNo: 'Q-1' });
    expect(calls[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(calls[0]?.headers.get('Idempotency-Key')).toBe('key-1');
  });
});

describe('apiRequest 토큰 갱신', () => {
  it('만료된 동시 요청 5개 → refresh는 1번, 모두 새 토큰으로 다시 보내 성공', async () => {
    const calls = expiredTokenBackend();
    setAccessToken('old');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => apiRequest<{ total: number }>('/orders')),
    );
    expect(results.every((r) => r.total === 0)).toBe(true);
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/orders')).toBe(10);
    expect(getAccessToken()).toBe('new');
  });

  it('401 REFRESH_TOKEN_ROTATED는 한 번만 다시 시도한다', async () => {
    let refreshCount = 0;
    const calls = expiredTokenBackend(() =>
      ++refreshCount === 1
        ? apiError(401, 'REFRESH_TOKEN_ROTATED')
        : json(200, { accessToken: 'new', expiresIn: 900 }),
    );
    setAccessToken('old');
    await expect(apiRequest('/orders')).resolves.toMatchObject({ total: 0 });
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(2);
  });

  it('refresh도 401이면 원래 오류를 던지고 로그인 종료를 알린다', async () => {
    expiredTokenBackend(() => apiError(401, 'UNAUTHORIZED'));
    const expired = vi.fn();
    const unsubscribe = onSessionExpired(expired);
    setAccessToken('old');
    await expect(apiRequest('/orders')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(expired).toHaveBeenCalledOnce();
    expect(getAccessToken()).toBeNull();
    unsubscribe();
  });

  it('공개 API(auth: false)는 토큰을 붙이지 않고 401이어도 갱신하지 않는다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/login': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    setAccessToken('token');
    await expect(
      apiRequest('/auth/login', { method: 'POST', auth: false, body: {} }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(calls[0]?.headers.has('Authorization')).toBe(false);
    expect(countCalls(calls, 'POST /api/v1/auth/refresh')).toBe(0);
  });
});
