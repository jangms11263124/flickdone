import { vi } from 'vitest';

/** 테스트용 가짜 백엔드. 전역 fetch를 바꿔 `METHOD /api/v1/경로`별 응답을 돌려준다 */
export type BackendCall = {
  method: string;
  path: string;
  headers: Headers;
  credentials: RequestCredentials | undefined;
  body: unknown;
};

type Handler = (call: BackendCall) => Response | Promise<Response>;

export function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function apiError(
  status: number,
  code: string,
  details: Record<string, unknown> = {},
): Response {
  return json(status, { error: { code, message: code, details } });
}

export function fakeBackend(routes: Record<string, Handler>): BackendCall[] {
  const calls: BackendCall[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const call: BackendCall = {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      headers: new Headers(init.headers),
      credentials: init.credentials,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${url.pathname}`];
    return handler ? handler(call) : apiError(404, 'NOT_FOUND');
  });
  return calls;
}

export const countCalls = (calls: BackendCall[], key: string) =>
  calls.filter((c) => `${c.method} ${c.path.split('?')[0]}` === key).length;
