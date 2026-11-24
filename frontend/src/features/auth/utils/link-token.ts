/**
 * 메일 링크(비밀번호 재설정 · 초대 수락)의 token을 주소 대신 이 탭에 둔다.
 * 주소의 `?token=`은 처음 읽을 때 빼므로(useLinkToken) 새로고침하면 여기서 다시 읽는다. 탭을 닫으면 사라진다.
 * 저장소를 못 쓰면(사생활 보호 모드 등) 이 탭 메모리에만 두어, 새로고침하면 메일 링크를 다시 눌러야 한다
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

/** 이 탭에 둔 token. 없으면 null */
export function readLinkToken(name: LinkTokenName): string | null {
  let kept: string | null = null;
  try {
    kept = globalThis.sessionStorage.getItem(storageKey(name));
  } catch {
    // 아래 메모리를 본다
  }
  return kept ?? memory.get(name) ?? null;
}

/** token을 두거나(token) 잊는다(null). 메모리는 저장소에 적지 못했을 때만 쓴다 */
export function keepLinkToken(name: LinkTokenName, token: string | null) {
  memory.delete(name);
  try {
    if (token) globalThis.sessionStorage.setItem(storageKey(name), token);
    else globalThis.sessionStorage.removeItem(storageKey(name));
  } catch {
    if (token) memory.set(name, token);
  }
  for (const listener of listeners) listener();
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
