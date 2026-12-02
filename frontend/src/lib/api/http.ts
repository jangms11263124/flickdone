import { ApiError, NETWORK_ERROR, UNEXPECTED_RESPONSE } from './api-error';
import { AUTH_AUDIENCE_HEADER, getAuthAudience } from './auth-audience';

/** 모든 API의 기본 경로 (docs/api.md 0장). 개발 서버는 next.config.ts rewrites로 백엔드에 넘긴다 */
export const API_BASE = '/api/v1';

/**
 * 같은 출처로 요청을 보낸다. refresh·비회원 쿠키가 SameSite=Strict라 같은 출처여야 실리고,
 * 쿠키로 인증하는 요청은 CSRF 방지 헤더가 필수라 모든 요청에 붙인다 (docs/api.md 2장 비회원 세션 CSRF).
 * 이 탭이 고객 · 관리자 중 어느 쪽 로그인인지도 붙인다(X-Auth-Audience, auth-audience.ts). 로그인 · 갱신 · 로그아웃이 그쪽 쿠키를 쓴다
 */
export async function send(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  // SSE 연결은 text/event-stream을 따로 준다 (event-stream.ts)
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (!headers.has(AUTH_AUDIENCE_HEADER)) {
    headers.set(AUTH_AUDIENCE_HEADER, getAuthAudience());
  }
  try {
    return await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      credentials: 'same-origin',
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause;
    }
    throw new ApiError(0, NETWORK_ERROR, '서버에 연결할 수 없습니다.');
  }
}

/** 성공이면 본문을 그대로(감싸지 않음), 실패면 에러 형식으로 ApiError를 던진다 */
export async function readBody<T>(response: Response): Promise<T> {
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const body: unknown = await response.json().catch(() => null);
  if (isErrorBody(body)) {
    const { code, message, details } = body.error;
    throw new ApiError(response.status, code, message, details ?? {});
  }
  throw new ApiError(
    response.status,
    UNEXPECTED_RESPONSE,
    '알 수 없는 응답입니다.',
  );
}

type ErrorBody = {
  error: { code: string; message: string; details?: Record<string, unknown> };
};

function isErrorBody(body: unknown): body is ErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) {
    return false;
  }
  const { error } = body;
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  );
}
