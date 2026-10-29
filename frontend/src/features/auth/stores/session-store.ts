import { create } from 'zustand';
import {
  isApiError,
  onSessionExpired,
  refreshAccessToken,
  resetGuestSession,
  setAccessToken,
} from '@/lib/api';
import { claimGuestQuote, fetchMe, requestLogout } from '../api/auth-api';
import type { SessionStatus, SessionUser } from '../types/session';

type SessionState = { status: SessionStatus; user: SessionUser | null };

/** 로그인 상태. 고객 헤더·백오피스·로그인 필요 화면이 같이 본다 */
export const useSessionStore = create<SessionState>(() => ({
  status: 'loading',
  user: null,
}));

function endLocalSession(): void {
  setAccessToken(null);
  useSessionStore.setState({ status: 'guest', user: null });
}

// 쓰는 도중 refresh가 401로 거절되면(다른 기기 로그아웃·토큰 폐기) 비회원으로
onSessionExpired(endLocalSession);

// 한 탭에서 로그아웃하면 다른 탭도 메모리의 accessToken을 바로 지운다 (그대로 두면 최대 15분 더 요청 가능)
const SIGNED_OUT = 'signed-out';
const authChannel =
  globalThis.window === undefined ? null : new BroadcastChannel('auth');
authChannel?.addEventListener('message', (event: MessageEvent) => {
  if (event.data === SIGNED_OUT) endLocalSession();
});

let restoring: Promise<void> | null = null;

/**
 * 앱을 열 때 refresh 쿠키로 로그인 상태를 되살린다. 여러 번 불려도 한 번만 실행.
 * 401이면 비회원, 네트워크·서버 오류면 loading으로 두고 오류를 던진다(부르는 쪽이 다시 시도).
 */
export function restoreSession(): Promise<void> {
  restoring ??= (async () => {
    const token = await refreshAccessToken(); // 401이면 null
    if (token) await loadUser();
    else endLocalSession();
  })().catch((error: unknown) => {
    restoring = null;
    throw error;
  });
  return restoring;
}

/**
 * 가져올 것이 없으면(404 남의 견적 · 409 세션 없음 · 403 운영자 계정 등 4xx) 그냥 로그인한다.
 * 연결 · 서버 오류는 던져서 로그인을 다시 하게 한다. 넘어가면 돌아간 견적 화면이 회원 요청으로 404가 된다
 */
function skipNothingToClaim(error: unknown): void {
  if (isApiError(error) && error.status >= 400 && error.status < 500) return;
  throw error;
}

/**
 * 로그인·가입 응답의 accessToken으로 세션을 시작한다. 끝나면 status가 authenticated이고,
 * 바로 뒤 GET /me가 401이면 guest로 끝난다(오류는 던지지 않음). 네트워크·서버 오류는 토큰을 지우고 던진다.
 * claimQuoteNo가 있으면 비회원으로 만들던 그 견적을 먼저 계정으로 가져온다(docs/api.md 2장 가져오기).
 * 로그인 상태가 되면 곧바로 그 견적 화면으로 옮겨 가 읽으므로 상태를 바꾸기 전에 끝낸다
 */
export async function startSession(
  accessToken: string,
  claimQuoteNo?: string | null,
): Promise<void> {
  setAccessToken(accessToken);
  // 가져오기로 비회원 세션이 닫힐 수 있어, 로그아웃 뒤 비회원 요청은 세션부터 다시 연다
  resetGuestSession();
  try {
    if (claimQuoteNo) {
      await claimGuestQuote(claimQuoteNo).catch(skipNothingToClaim);
    }
    await loadUser();
  } catch (error) {
    // 화면은 로그인 전인데 토큰만 남아 요청이 로그인한 사람으로 나가지 않게
    setAccessToken(null);
    throw error;
  }
}

/**
 * 로그아웃. refresh 쿠키는 httpOnly라 서버만 지울 수 있으므로 서버 요청이 성공해야 끝난 것으로 본다.
 * 실패하면 로그인 상태를 그대로 두고 오류를 던진다(지우면 새로고침 때 다시 로그인돼 공용 PC에서 위험).
 * leave(페이지를 새로 여는 이동)를 주면 이 탭은 토큰만 지우고 화면 상태는 그대로 둔 채 떠난다
 * (비회원으로 먼저 바꾸면 로그인 필요 화면이 본문을 비우고 /login?next=로 보내 leave의 이동과 겹친다)
 */
export async function signOut(leave?: () => void): Promise<void> {
  await requestLogout();
  authChannel?.postMessage(SIGNED_OUT);
  if (!leave) {
    endLocalSession();
    return;
  }
  setAccessToken(null);
  leave();
}

async function loadUser(): Promise<void> {
  try {
    const user = await fetchMe();
    useSessionStore.setState({ status: 'authenticated', user });
  } catch (error) {
    if (isApiError(error) && error.status === 401) {
      endLocalSession();
      return;
    }
    throw error;
  }
}
