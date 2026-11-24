/**
 * 메일 링크(비밀번호 재설정 · 초대 수락)의 token을 주소 대신 이 탭에 둔다.
 * - 이 문서(페이지를 연 뒤 닫거나 새로고침하기 전까지)에서 받은 token은 메모리에 둔다. 주소에서 token을 뺀 뒤에도 화면이 이어진다
 * - 새로고침에 대비해 탭 저장소에도 적는다. 같은 화면을 새로고침했을 때만 되살리고(reloadedHere),
 *   주소창에 쳐서 새로 들어온 진입이면 쓰지 않고 지운다(dropStaleLinkToken). 공용 PC에서 앞사람이 링크를 연 탭으로
 *   다음 사람이 그 계정 비밀번호를 바꾸지 않게 한다
 * 저장소를 못 쓰면(사생활 보호 모드 등) 메모리에만 있어, 새로고침하면 메일 링크를 다시 눌러야 한다
 */
export type LinkTokenName =
  'password-reset' | 'backoffice-password-reset' | 'accept-invite';

const storageKey = (name: LinkTokenName) => `flickdone:link-token:${name}`;
const memory = new Map<LinkTokenName, string>();
const listeners = new Set<() => void>();

/** 바뀌면 알린다(useSyncExternalStore) */
export function subscribeLinkToken(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 이 문서에서 받은 token. 없고 restore(같은 화면 새로고침)면 탭 저장소에 적어 둔 것. 없으면 null */
export function readLinkToken(
  name: LinkTokenName,
  restore: boolean,
): string | null {
  const held = memory.get(name);
  if (held) return held;
  if (!restore) return null;
  try {
    return globalThis.sessionStorage.getItem(storageKey(name));
  } catch {
    return null;
  }
}

/** token을 두거나(token) 잊는다(null) */
export function keepLinkToken(name: LinkTokenName, token: string | null) {
  if (token) memory.set(name, token);
  else memory.delete(name);
  try {
    if (token) globalThis.sessionStorage.setItem(storageKey(name), token);
    else globalThis.sessionStorage.removeItem(storageKey(name));
  } catch {
    // 메모리에만 둔다
  }
  for (const listener of listeners) listener();
}

/** 이 문서에서 받지 않은 token(앞 문서가 적어 둔 것)을 탭 저장소에서 지운다. 새로 들어온 진입에서 부른다 */
export function dropStaleLinkToken(name: LinkTokenName) {
  if (memory.has(name)) return;
  try {
    globalThis.sessionStorage.removeItem(storageKey(name));
  } catch {
    // 지울 것이 없다
  }
}

/**
 * 이 화면을 새로고침으로 다시 열었는지: 이 문서를 연 방식이 새로고침이고 그때 주소가 지금 화면과 같다.
 * 주소창에 쳐서 새로 들어왔거나, 다른 화면을 새로고침한 뒤 앱 안에서 옮겨 왔으면 아니다.
 * 알 수 없으면(navigation 항목이 없는 브라우저 · 시험 환경) 아니라고 본다(앞 문서의 token을 쓰지 않는 쪽)
 */
export function reloadedHere(): boolean {
  try {
    const [entry] = globalThis.performance.getEntriesByType(
      'navigation',
    ) as PerformanceNavigationTiming[];
    return (
      entry?.type === 'reload' &&
      new URL(entry.name).pathname === globalThis.location.pathname
    );
  } catch {
    return false;
  }
}

/**
 * 주소에서 `?token=`만 뺀다. 같은 화면에 머물고 방문 기록의 이 항목 주소도 바뀐다.
 * state를 비워 보내야 Next가 자기 상태를 옮겨 담고 바뀐 주소를 useSearchParams에 알린다
 */
export function removeTokenFromAddress() {
  const url = new URL(globalThis.location.href);
  if (!url.searchParams.has('token')) return;
  url.searchParams.delete('token');
  globalThis.history.replaceState(
    null,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
}
