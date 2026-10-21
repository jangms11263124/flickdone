import { create } from 'zustand';
import {
  isApiError,
  onSessionExpired,
  refreshAccessToken,
  setAccessToken,
} from '@/lib/api';
import { fetchMe, requestLogout } from '../api/auth-api';
import type { SessionStatus, SessionUser } from '../types/session';

type SessionState = { status: SessionStatus; user: SessionUser | null };

/** 로그인 상태. 고객 헤더·백오피스·로그인 필요 화면이 같이 본다 */
export const useSessionStore = create<SessionState>(() => ({
  status: 'loading',
  user: null,
}));

const toGuest = () => useSessionStore.setState({ status: 'guest', user: null });

// 쓰는 도중 refresh가 거절되면(다른 탭 로그아웃·토큰 폐기) 비회원으로
onSessionExpired(toGuest);

let restoring: Promise<void> | null = null;

/** 앱을 열 때 refresh 쿠키로 로그인 상태를 되살린다. 여러 번 불려도 한 번만 실행 */
export function restoreSession(): Promise<void> {
  restoring ??= (async () => {
    const token = await refreshAccessToken().catch(() => null);
    if (token) await loadUser();
    else toGuest();
  })();
  return restoring;
}

/** 로그인·가입 응답의 accessToken으로 세션을 시작한다 (S15P31D110-125 로그인 화면에서 사용) */
export async function startSession(accessToken: string): Promise<void> {
  setAccessToken(accessToken);
  await loadUser();
}

/** 로그아웃. 서버 요청이 실패해도 이 브라우저의 로그인 상태는 지운다 */
export async function signOut(): Promise<void> {
  try {
    await requestLogout();
  } finally {
    setAccessToken(null);
    toGuest();
  }
}

async function loadUser(): Promise<void> {
  try {
    const user = await fetchMe();
    useSessionStore.setState({ status: 'authenticated', user });
  } catch (error) {
    if (isApiError(error) && error.status === 401) setAccessToken(null);
    toGuest();
  }
}
