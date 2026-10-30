import 'client-only';
import { getAccessToken } from './access-token';
import { isApiError } from './api-error';
import { readBody, send } from './http';

let starting: Promise<void> | null = null;

/**
 * 로그인하지 않았으면 비회원 세션을 연다 (POST /guest-session, 204 · 쿠키만). 로그인했으면 아무것도 하지 않는다.
 * 첫 업로드 전에 부르고, 여러 파일을 동시에 올려도 한 번만 · 탭 사이에서도 Web Locks로 하나만 보낸다 (docs/api.md 2장 비회원 세션).
 * 이미 유효한 세션 쿠키가 있으면 서버가 그대로 쓰므로 다시 불러도 새로 만들지 않는다
 */
export function ensureGuestSession(): Promise<void> {
  if (getAccessToken()) return Promise.resolve();
  starting ??= withGuestLock(async () => {
    await readBody<void>(await send('/guest-session', { method: 'POST' }));
  }).catch((error: unknown) => {
    starting = null;
    throw error;
  });
  return starting;
}

/**
 * 비회원 세션이 필요한 요청을 보낸다. 세션이 만료 · 닫혀 `401 GUEST_SESSION_REQUIRED`가 오면
 * 세션을 다시 열고 한 번만 다시 보낸다 (가져오기로 세션이 닫힌 뒤 로그아웃한 경우 등)
 */
export async function withGuestSession<T>(
  request: () => Promise<T>,
): Promise<T> {
  const opened = ensureGuestSession();
  await opened;
  try {
    return await request();
  } catch (error) {
    if (getAccessToken() || !isApiError(error, 'GUEST_SESSION_REQUIRED')) {
      throw error;
    }
    // 같이 실패한 요청(파일 여러 개 동시 업로드)이 세션을 한 번만 다시 열게, 아직 아무도 다시 열지 않았을 때만 비운다
    if (starting === opened) starting = null;
    await ensureGuestSession();
    return request();
  }
}

/** 로그인하면 부른다. 가져오기로 세션이 닫혔을 수 있어 다음 비회원 요청은 세션부터 다시 연다 */
export function resetGuestSession(): void {
  starting = null;
}

async function withGuestLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    return task();
  }
  // lib.dom 타입이 비동기 콜백 결과를 Promise<Promise<T>>로 봐서 await로 푼다
  return await navigator.locks.request('guest-session', task);
}
