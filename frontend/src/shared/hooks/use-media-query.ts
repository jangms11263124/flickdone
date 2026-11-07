'use client';

import { useCallback, useSyncExternalStore } from 'react';

/** 휴대폰 폭 (Tailwind `max-md`와 같은 경계, 48rem 미만). docs/ui-rules.md 7장 */
export const PHONE_QUERY = '(width < 48rem)';

/**
 * 미디어 쿼리가 맞는지. 화면 폭이 바뀌면 다시 그린다.
 * 서버 · matchMedia가 없는 환경(테스트)에서는 false로 본다. 모양만 다르면 CSS(`max-md:`)로 나누고,
 * 휴대폰에서만 요청을 보내는 것처럼 동작이 다를 때만 쓴다
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = globalThis.matchMedia?.(query);
      media?.addEventListener?.('change', onChange);
      return () => media?.removeEventListener?.('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => globalThis.matchMedia?.(query).matches ?? false,
    () => false,
  );
}
