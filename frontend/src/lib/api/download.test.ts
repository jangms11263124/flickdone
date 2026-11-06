import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  NETWORK_ERROR,
  apiDownload,
  fileNameFromDisposition,
  setAccessToken,
} from './index';
import { apiError, fakeBackend, json } from './test-backend';

function pdf(disposition?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/pdf' });
  if (disposition) headers.set('Content-Disposition', disposition);
  return new Response(new Blob(['%PDF-1.4']), { status: 200, headers });
}

beforeEach(() => setAccessToken(null));
afterEach(() => vi.unstubAllGlobals());

describe('fileNameFromDisposition', () => {
  it.each([
    ['attachment; filename="quote-Q-1-r2.pdf"', 'quote-Q-1-r2.pdf'],
    ['attachment; filename=order-ORD-1.pdf', 'order-ORD-1.pdf'],
    // 한글 이름은 filename*(UTF-8)을 먼저 읽는다
    [
      `attachment; filename="__.pdf"; filename*=UTF-8''%EA%B2%AC%EC%A0%81.pdf`,
      '견적.pdf',
    ],
    [`attachment; filename*=UTF-8'ko'%EA%B2%AC%EC%A0%81.pdf`, '견적.pdf'],
    // 인코딩이 잘못되면 filename으로
    [`attachment; filename="a.pdf"; filename*=UTF-8''%E0%A4%A`, 'a.pdf'],
    // 경로는 지우고 이름만
    ['attachment; filename="../../etc/quote.pdf"', 'quote.pdf'],
  ])('%s → %s', (header, name) => {
    expect(fileNameFromDisposition(header)).toBe(name);
  });

  it.each([null, '', 'attachment', 'attachment; filename=""'])(
    '이름이 없으면 null (%s)',
    (header) => {
      expect(fileNameFromDisposition(header)).toBeNull();
    },
  );
});

describe('apiDownload', () => {
  it('로그인 토큰을 붙여 받고, 본문과 응답 헤더의 파일 이름을 돌려준다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1/pdf': () =>
        pdf('attachment; filename="quote-Q-1-r2.pdf"'),
    });
    setAccessToken('token');

    const file = await apiDownload('/quotes/Q-1/pdf');

    expect(file.fileName).toBe('quote-Q-1-r2.pdf');
    expect(await file.blob.text()).toBe('%PDF-1.4');
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(calls[0]?.headers.get('X-Requested-With')).toBe('XMLHttpRequest');
    expect(calls[0]?.credentials).toBe('same-origin');
  });

  it('파일 이름 헤더가 없으면 null', async () => {
    fakeBackend({ 'GET /api/v1/quotes/Q-1/pdf': () => pdf() });
    await expect(apiDownload('/quotes/Q-1/pdf')).resolves.toMatchObject({
      fileName: null,
    });
  });

  it('실패는 apiRequest와 같은 ApiError', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1/pdf': () =>
        apiError(409, 'QUOTE_PDF_UNAVAILABLE'),
    });
    await expect(apiDownload('/quotes/Q-1/pdf')).rejects.toMatchObject({
      status: 409,
      code: 'QUOTE_PDF_UNAVAILABLE',
    });
  });

  it('토큰이 만료되면 갱신한 뒤 한 번 다시 받는다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1/pdf': (call) =>
        call.headers.get('Authorization') === 'Bearer new'
          ? pdf('attachment; filename="quote-Q-1-r1.pdf"')
          : apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'new', expiresIn: 900 }),
    });
    setAccessToken('old');

    await expect(apiDownload('/quotes/Q-1/pdf')).resolves.toMatchObject({
      fileName: 'quote-Q-1-r1.pdf',
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/v1/quotes/Q-1/pdf',
      'POST /api/v1/auth/refresh',
      'GET /api/v1/quotes/Q-1/pdf',
    ]);
  });

  it('서버에 닿지 못하면 NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    const error: unknown = await apiDownload('/quotes/Q-1/pdf').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: NETWORK_ERROR });
  });

  it('본문을 받다가 끊겨도 NETWORK_ERROR', async () => {
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError('terminated'));
        },
      }),
      { status: 200 },
    );
    fakeBackend({ 'GET /api/v1/quotes/Q-1/pdf': () => broken });
    await expect(apiDownload('/quotes/Q-1/pdf')).rejects.toMatchObject({
      code: NETWORK_ERROR,
    });
  });
});
