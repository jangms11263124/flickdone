// accessToken을 모듈 변수에 두므로 서버(Server Component)에서 import하면 모든 사용자가 공유하게 된다 → 빌드에서 막는다
import 'client-only';
import type { ApiResponse } from '@/shared/types/api';
import { isApiError } from './api-error';
import { readBody, send } from './http';

type RefreshResponse = ApiResponse<'/auth/refresh', 'post'>;

// accessToken은 메모리에만 둔다(새로고침하면 refresh 쿠키로 다시 받음, docs/api.md 0장 인증)
let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
const expiredListeners = new Set<() => void>();

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

/** refresh가 거절돼 로그인이 끝났을 때 알린다 (다른 탭 로그아웃, 토큰 폐기 등) */
export function onSessionExpired(listener: () => void): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}

/**
 * refresh 쿠키로 accessToken을 다시 받는다 (POST /auth/refresh). 새 토큰, 로그인이 끝났으면 null.
 * - 한 탭에서 동시에 불려도 요청은 하나만 보낸다
 * - 탭 사이에서는 Web Locks로 차례대로 보낸다. 두 탭이 같은 refresh 토큰을 동시에 쓰면
 *   서버가 탈취로 보고 로그인 묶음 전체를 폐기한다 (docs/api.md 2장)
 * - 401 REFRESH_TOKEN_ROTATED(다른 탭이 방금 교체함)는 한 번만 다시 시도한다
 * - 401이어도 그사이 로그인으로 토큰이 바뀌었으면 지우지 않고 그 토큰을 돌려준다
 *   (앱을 열 때의 복원이 로그인보다 늦게 끝나도 방금 한 로그인을 지우지 않게)
 */
export function refreshAccessToken(): Promise<string | null> {
  refreshing ??= withRefreshLock(() => requestRefresh()).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function requestRefresh(
  retried = false,
  before = accessToken,
): Promise<string | null> {
  try {
    const response = await send('/auth/refresh', { method: 'POST' });
    const { accessToken: token } = await readBody<RefreshResponse>(response);
    accessToken = token;
    return token;
  } catch (error) {
    if (!retried && isApiError(error, 'REFRESH_TOKEN_ROTATED')) {
      return requestRefresh(true, before);
    }
    if (isApiError(error) && error.status === 401) {
      if (accessToken !== before) return accessToken;
      accessToken = null;
      expiredListeners.forEach((listener) => listener());
      return null;
    }
    throw error; // 네트워크·서버 오류는 로그인 상태를 건드리지 않고 넘긴다
  }
}

async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    return task();
  }
  // lib.dom 타입이 비동기 콜백 결과를 Promise<Promise<T>>로 봐서 await로 푼다
  return await navigator.locks.request('auth-refresh', task);
}
