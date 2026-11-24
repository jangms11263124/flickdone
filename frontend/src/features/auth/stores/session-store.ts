import { create } from 'zustand';
import {
  getAuthAudience,
  isApiError,
  onSessionExpired,
  refreshAccessToken,
  resetGuestSession,
  setAccessToken,
  setAuthAudience,
  type AuthAudience,
} from '@/lib/api';
import { claimGuestQuote, fetchMe, requestLogout } from '../api/auth-api';
import type { SessionStatus, SessionUser } from '../types/session';

type SessionState = { status: SessionStatus; user: SessionUser | null };

/** 로그인 상태. 고객 헤더·백오피스·로그인 필요 화면이 같이 본다 */
export const useSessionStore = create<SessionState>(() => ({
  status: 'loading',
  user: null,
}));

/**
 * 이 탭의 로그인이 끝났다(로그아웃 · 다른 탭 로그아웃 · refresh 401 · GET /me 401). 비회원으로 바꾼다.
 * 회원으로 쓰던 탭이면 이 탭 저장소의 기록도 지운다(clearTabRecords). 로그인이 만료된 뒤 새로고침해 되살리기가 401로
 * 끝나도 회원 표시(MEMBER_TAB_KEY)로 알아본다. 처음부터 비회원이던 탭은 비회원이 쓰던 기록(첫 화면 말로 만들기 등)이라 그대로 둔다
 */
function endLocalSession(): void {
  const wasMember =
    useSessionStore.getState().status === 'authenticated' ||
    readTab(memberTabKey()) !== null;
  setAccessToken(null);
  // 다음에 이 탭에서 로그인하는 사람에게 앞 사람의 비회원 견적을 옮기지 않게
  setPendingClaim(null);
  setFailedClaim(null);
  if (wasMember) clearTabRecords();
  useSessionStore.setState({ status: 'guest', user: null });
}

/** 이 서비스가 탭 저장소(sessionStorage)에 두는 키의 앞부분 */
const TAB_RECORD_PREFIX = 'flickdone:';

/**
 * 이 탭이 회원으로 로그인했던 쪽(고객 · 관리자) 표시. 로그인하면 적고 clearTabRecords가 함께 지운다.
 * 쪽마다 따로 두어, 로그인한 고객 탭이 관리자 로그인 전 화면으로 넘어가도 고객 기록을 지우지 않는다
 */
const memberTabKey = () => `${TAB_RECORD_PREFIX}member:${getAuthAudience()}`;

/**
 * 공용 PC에서 다음 사람이 앞 사람의 기록을 보지 않게 이 탭 저장소의 `flickdone:` 키를 모두 지운다
 * (말로 만들기의 글 · 해석 · 파일 id · 이름, 가져오기 견적 번호, 넘겨받은 이메일 등). 저장소를 못 쓰면 지울 것도 없다
 */
function clearTabRecords(): void {
  try {
    const storage = globalThis.sessionStorage;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(TAB_RECORD_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // 위 설명대로 지울 것이 없다
  }
}

// 가져오기 견적 번호는 이 탭에만 둔다(새로고침해도 남고 탭을 닫으면 사라짐).
// 저장소를 못 쓰면(사생활 보호 모드 등) 없는 것으로 보고, 새로고침 뒤 다시 가져오기만 빠진다
// - 남은 것: 로그인 직후 가져오기가 연결 · 서버 오류로 끝나 새로고침 뒤 다시 가져올 견적
// - 포기한 것: 복원에서 몇 번 실패해 포기한 견적. 그 견적 화면이 "다시 가져오기"를 보인다
const PENDING_CLAIM_KEY = 'flickdone:pending-claim';
const FAILED_CLAIM_KEY = 'flickdone:failed-claim';

function readTab(key: string): string | null {
  try {
    return globalThis.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeTab(key: string, quoteNo: string | null): void {
  try {
    if (quoteNo) globalThis.sessionStorage.setItem(key, quoteNo);
    else globalThis.sessionStorage.removeItem(key);
  } catch {
    // 위 설명대로 없는 것으로 본다
  }
}

const pendingClaim = () => readTab(PENDING_CLAIM_KEY);
const setPendingClaim = (quoteNo: string | null) =>
  writeTab(PENDING_CLAIM_KEY, quoteNo);
const setFailedClaim = (quoteNo: string | null) =>
  writeTab(FAILED_CLAIM_KEY, quoteNo);

/** 가져올 것이 없는 응답(404 남의 견적 · 409 세션 없음 · 403 운영자 계정 등 4xx) */
function nothingToClaim(error: unknown): boolean {
  return isApiError(error) && error.status >= 400 && error.status < 500;
}

// 쓰는 도중 refresh가 401로 거절되면(다른 기기 로그아웃·토큰 폐기) 비회원으로
onSessionExpired(endLocalSession);

// 한 탭에서 로그아웃하면 같은 쪽(고객 · 관리자) 다른 탭도 메모리의 accessToken을 바로 지운다 (그대로 두면 최대 15분 더 요청 가능).
// 쪽마다 refresh 쿠키가 따로라 관리자 로그아웃이 고객 창을, 고객 로그아웃이 관리자 창을 끝내지 않는다
const SIGNED_OUT = 'signed-out';
type SignedOutMessage = { type: typeof SIGNED_OUT; audience: AuthAudience };
const isSignedOut = (data: unknown): data is SignedOutMessage =>
  typeof data === 'object' &&
  data !== null &&
  'type' in data &&
  data.type === SIGNED_OUT &&
  'audience' in data;
const authChannel =
  globalThis.window === undefined ? null : new BroadcastChannel('auth');
authChannel?.addEventListener('message', (event: MessageEvent) => {
  if (isSignedOut(event.data) && event.data.audience === getAuthAudience()) {
    endLocalSession();
  }
});

let restoring: Promise<void> | null = null;
/**
 * 쪽을 넘어갈 때마다 올린다. 되살리기 · 로그인은 시작할 때 값을 기억하고, 기다리는 사이 값이 바뀌었으면
 * 로그인 상태 · 토큰을 건드리지 않고 끝낸다. 앞 쪽의 늦은 응답이 새 쪽 로그인을 지우거나(401 → 비회원)
 * 다른 쪽 사용자로 덮지 않게 한다 (MR !451 리뷰 P3)
 */
let generation = 0;
const isStale = (started: number) => started !== generation;

/**
 * 탭이 고객 · 관리자 쪽을 넘어가면(주소가 /backoffice 안팎으로 바뀜) 그쪽 쿠키로 로그인을 다시 되살리게 한다.
 * 바뀌었으면 로그인 상태를 loading으로 되돌리고 true. 앞 쪽 토큰은 access-token이 지운다. 되살리기는 부르는 쪽이 restoreSession으로 한다.
 * 앞 쪽에서 진행 중이던 되살리기는 끝나도 결과를 버린다(generation)
 */
export function switchSessionAudience(next: AuthAudience): boolean {
  if (!setAuthAudience(next)) return false;
  generation += 1;
  restoring = null;
  restoreClaimFailures = 0;
  useSessionStore.setState({ status: 'loading', user: null });
  return true;
}
// 앱을 연 뒤 복원에서 남은 견적 가져오기가 실패한 횟수. 이만큼 실패하면 가져오기를 포기하고 로그인한다
let restoreClaimFailures = 0;
const RESTORE_CLAIM_TRIES = 3;

/**
 * 앱을 열 때 refresh 쿠키로 로그인 상태를 되살린다. 여러 번 불려도 한 번만 실행.
 * 401이면 비회원, 네트워크·서버 오류면 loading으로 두고 오류를 던진다(부르는 쪽이 다시 시도).
 * 로그인 직후 가져오지 못한 견적이 이 탭에 남아 있으면 로그인 상태로 바꾸기 전에 먼저 가져온다.
 * 로그인 화면은 로그인 상태가 되자마자 그 견적으로 옮겨 가므로, 가져오기가 끝나기 전에는 로그인 상태로 두지 않는다.
 * 가져오기만 계속 실패하면(서버 오류) 이 탭이 빈 화면에 머물지 않게 몇 번 뒤 포기하고 로그인한다.
 * 기다리는 사이 탭이 다른 쪽으로 넘어가면(switchSessionAudience) 결과를 버리고 오류도 던지지 않는다. 새 쪽 되살리기가 상태를 정한다
 */
export function restoreSession(): Promise<void> {
  if (restoring) return restoring;
  const started = generation;
  const run: Promise<void> = (async () => {
    const token = await refreshAccessToken(); // 401이면 null
    if (isStale(started)) return;
    if (!token) {
      endLocalSession();
      return;
    }
    const quoteNo = pendingClaim();
    try {
      await claimQuote(quoteNo);
    } catch (error) {
      if (isStale(started)) return;
      restoreClaimFailures += 1;
      if (restoreClaimFailures < RESTORE_CLAIM_TRIES) throw error;
      // 포기한다. 그 견적은 비회원 세션에 남고, 회원으로 열면 그 화면이 "다시 가져오기"를 보인다
      setPendingClaim(null);
      setFailedClaim(quoteNo);
    }
    if (isStale(started)) return;
    await loadUser(started);
  })().catch((error: unknown) => {
    // 새 쪽 되살리기가 이미 restoring을 차지했으면 지우지 않는다
    if (restoring === run) restoring = null;
    if (isStale(started)) return;
    throw error;
  });
  restoring = run;
  return run;
}

/**
 * 비회원으로 만든 견적을 방금 로그인한 계정으로 가져온다 (docs/api.md 2장 가져오기).
 * 가져올 것이 없으면(404 남의 견적 · 409 세션 없음 · 403 운영자 계정 등 4xx) 넘어간다.
 * 연결 · 서버 오류면 견적 번호를 남겨 두고 던진다. 넘어가면 돌아간 견적 화면이 회원 요청으로 404가 된다.
 * 이미 옮겨졌는데 응답만 잃었으면 서버가 다시 200을 준다(같은 요청 재시도)
 */
async function claimQuote(quoteNo: string | null): Promise<void> {
  if (!quoteNo) return;
  try {
    await claimGuestQuote(quoteNo);
  } catch (error) {
    if (!nothingToClaim(error)) throw error;
  }
  setPendingClaim(null);
}

/** 복원에서 가져오기를 포기한 견적 번호(이 탭). 없으면 null */
export function failedClaimQuoteNo(): string | null {
  return readTab(FAILED_CLAIM_KEY);
}

/**
 * 포기했던 견적을 고객이 직접 다시 가져온다(견적 화면의 "다시 가져오기").
 * 옮겼으면 true, 가져올 것이 없으면(4xx: 비회원 세션이 끝남 등) false이고 둘 다 포기 기록을 지운다.
 * 연결 · 서버 오류는 기록을 남긴 채 던진다(다시 누를 수 있게)
 */
export async function retryFailedClaim(quoteNo: string): Promise<boolean> {
  try {
    await claimGuestQuote(quoteNo);
  } catch (error) {
    if (!nothingToClaim(error)) throw error;
    setFailedClaim(null);
    return false;
  }
  setFailedClaim(null);
  return true;
}

/**
 * 로그인·가입 응답의 accessToken으로 세션을 시작한다. 끝나면 status가 authenticated이고,
 * 바로 뒤 GET /me가 401이면 guest로 끝난다(오류는 던지지 않음). 네트워크·서버 오류는 토큰을 지우고 던진다.
 * claimQuoteNo가 있으면 비회원으로 만들던 그 견적을 먼저 계정으로 가져온다(claimQuote).
 * 로그인 상태가 되면 곧바로 그 견적 화면으로 옮겨 가 읽으므로 상태를 바꾸기 전에 끝낸다.
 * 가져오기가 연결 · 서버 오류면 로그인을 끝내지 않고 던진다. 서버는 이미 refresh 쿠키를 내렸으므로
 * 새로고침하면 restoreSession이 남겨 둔 견적을 다시 가져온 뒤 로그인 상태로 바꾼다
 */
export async function startSession(
  accessToken: string,
  claimQuoteNo?: string | null,
): Promise<void> {
  const started = generation;
  setAccessToken(accessToken);
  // 가져오기로 비회원 세션이 닫힐 수 있어, 로그아웃 뒤 비회원 요청은 세션부터 다시 연다
  resetGuestSession();
  // 이번 로그인이 가져올 견적만 남긴다(없으면 앞에 남은 것도 지운다). 앞 로그인에서 포기한 기록도 지운다
  setPendingClaim(claimQuoteNo ?? null);
  setFailedClaim(null);
  try {
    await claimQuote(claimQuoteNo ?? null);
    await loadUser(started);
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
  leaveSession(leave);
}

/**
 * 탈퇴(DELETE /me)를 마친 뒤 이 탭과 다른 탭의 로그인을 끝내고 leave로 떠난다.
 * 서버가 이미 토큰을 모두 폐기하고 refresh 쿠키를 지웠으므로 로그아웃 요청은 보내지 않는다.
 * 화면 상태는 signOut(leave)처럼 그대로 둔다(비회원으로 먼저 바꾸면 내 정보 화면이 /login?next=로 보낸다)
 */
export function endWithdrawnSession(leave: () => void): void {
  leaveSession(leave);
}

/**
 * 서버에서 로그인이 끝난 뒤. 다른 탭도 함께 끝내고, leave가 있으면 토큰과 이 탭 저장소 기록만 지운 채 떠난다
 * (endLocalSession은 회원 탭에서만 기록을 지우므로, 로그아웃 · 탈퇴는 상태와 상관없이 여기서 먼저 지운다)
 */
function leaveSession(leave?: () => void): void {
  authChannel?.postMessage({
    type: SIGNED_OUT,
    audience: getAuthAudience(),
  } satisfies SignedOutMessage);
  clearTabRecords();
  if (!leave) {
    endLocalSession();
    return;
  }
  setAccessToken(null);
  leave();
}

/**
 * 내 정보를 고친 응답(PATCH /me)이나 다시 받은 GET /me로 화면의 사용자 정보를 바꾼다.
 * 그사이 로그아웃했거나 다른 계정으로 로그인했으면 두지 않는다
 */
export function updateSessionUser(user: SessionUser): void {
  const current = useSessionStore.getState();
  if (
    current.status !== 'authenticated' ||
    current.user?.publicId !== user.publicId
  ) {
    return;
  }
  useSessionStore.setState({ user });
}

/**
 * 내 정보 화면을 열 때 GET /me로 다시 받는다(다른 탭 · 기기에서 고쳤을 수 있다).
 * 실패하면 보이던 정보를 둔다. 로그인이 끝났으면(refresh 401) onSessionExpired가 비회원으로 바꾼다
 */
export async function refreshSessionUser(signal?: AbortSignal): Promise<void> {
  const before = useSessionStore.getState().user;
  try {
    const user = await fetchMe(signal);
    // 기다리는 동안 내 정보를 고쳐 저장했으면 그 응답이 더 새롭다
    if (useSessionStore.getState().user === before) updateSessionUser(user);
  } catch {
    // 위 설명대로 보이던 정보를 둔다
  }
}

/**
 * 지금 로그인이 아직 살아 있는지 서버에 다시 확인한다. 폐기됐으면(GET /me 401, refresh도 401) 비회원으로 바꾼다.
 * 비밀번호 재설정을 마치면 서버가 그 계정의 로그인을 모두 폐기한다(docs/api.md 2장). 로그인한 채 그 계정을 재설정했으면
 * 로그인 화면이 옛 상태를 보고 바로 다른 화면으로 보내지 않게 먼저 부른다. 다른 계정의 링크였으면 로그인은 그대로다.
 * 연결 · 서버 오류면 상태를 그대로 둔다(다음 요청에서 다시 확인된다)
 */
export async function recheckSession(): Promise<void> {
  if (useSessionStore.getState().status !== 'authenticated') return;
  try {
    await loadUser();
  } catch {
    // 위 설명대로 그대로 둔다
  }
}

/**
 * 내 정보로 로그인 상태를 채운다. 로그인이 끝났으면(GET /me 401) 비회원으로 바꾼다.
 * started(되살리기 · 로그인을 시작한 때의 generation)를 주면, 기다리는 사이 탭이 다른 쪽으로 넘어갔을 때 상태를 건드리지 않는다
 */
async function loadUser(started = generation): Promise<void> {
  let user: SessionUser;
  try {
    user = await fetchMe();
  } catch (error) {
    if (isStale(started)) return;
    if (isApiError(error) && error.status === 401) {
      endLocalSession();
      return;
    }
    throw error;
  }
  if (isStale(started)) return;
  writeTab(memberTabKey(), '1');
  useSessionStore.setState({ status: 'authenticated', user });
}
