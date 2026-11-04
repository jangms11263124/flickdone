import 'client-only'; // 로그인 토큰을 쓰는 요청이라 브라우저에서만 (access-token.ts 참고)
import { isApiError } from './api-error';
import { getAccessToken, refreshAccessToken } from './access-token';
import { readBody, send } from './http';

type QueryValue = string | number | boolean | null | undefined;

export type ApiRequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** 쿼리 문자열. null·undefined 값은 뺀다 */
  query?: Record<string, QueryValue>;
  /** JSON으로 보낼 본문 */
  body?: unknown;
  /** 로그인 토큰을 붙이고, 만료되면 갱신한 뒤 한 번 다시 보낸다. 공개 API는 false */
  auth?: boolean;
  /** 멱등성 키 (POST /orders 필수 등, docs/api.md 0장). 같은 작업을 다시 보낼 때는 같은 키를 넘긴다 */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

/** 401 중 accessToken을 갱신하면 풀릴 수 있는 코드 (docs/api.md 11장) */
const RENEWABLE_CODES = new Set(['UNAUTHORIZED', 'LOGIN_REQUIRED']);

/**
 * `/api/v1` 공통 요청. 성공이면 응답 본문을 그대로(감싸지 않음) 돌려주고,
 * 실패면 `{ error: { code, message, details } }`로 ApiError를 던진다.
 */
export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  if (options.auth === false) return sendOnce<T>(path, options, null);
  return withTokenRenewal((token) => sendOnce<T>(path, options, token));
}

/**
 * 로그인 토큰을 붙여 보내고, 401이 토큰 만료면 갱신한 뒤 한 번만 다시 보낸다.
 * apiRequest와 SSE 연결(openEventStream)이 같은 규칙을 쓴다
 */
export async function withTokenRenewal<T>(
  attempt: (token: string | null) => Promise<T>,
): Promise<T> {
  const sentToken = getAccessToken();
  try {
    return await attempt(sentToken);
  } catch (error) {
    const renewable =
      isApiError(error) &&
      error.status === 401 &&
      RENEWABLE_CODES.has(error.code);
    if (!renewable) throw error;
    // 다른 요청이 그사이 갱신했으면 그 토큰으로, 아니면 갱신을 기다린다
    const current = getAccessToken();
    const token =
      current && current !== sentToken ? current : await refreshAccessToken();
    if (!token) throw error;
    return attempt(token);
  }
}

/** 멱등성 키 하나를 만든다. 재시도까지 같은 키를 써야 하므로 작업을 시작할 때 한 번만 만든다 */
export function createIdempotencyKey(): string {
  return crypto.randomUUID();
}

async function sendOnce<T>(
  path: string,
  { method = 'GET', query, body, idempotencyKey, signal }: ApiRequestOptions,
  token: string | null,
): Promise<T> {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
  const response = await send(withQuery(path, query), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  return readBody<T>(response);
}

function withQuery(path: string, query?: Record<string, QueryValue>): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
