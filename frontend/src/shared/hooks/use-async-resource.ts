'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';

export type AsyncResource<T> =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  /** stale: 조용한 재조회가 실패해 보이는 데이터가 최신이 아닐 수 있다 */
  | { status: 'ready'; data: T; stale: boolean };

/**
 * 키(주문번호 등)별로 하나를 불러오는 훅.
 * - 키가 바뀌면 앞 키의 데이터를 숨기고 앞 요청을 취소한다. 취소를 무시한 지연 응답도 반영하지 않는다.
 * - reload()는 화면을 불러오는 중으로 되돌리고 다시 받는다(처음 받기 실패의 다시 시도).
 * - refreshToken이 바뀌거나 refresh()를 부르면 보이던 데이터를 둔 채 조용히 다시 받는다.
 *   실패하면 보이던 데이터는 두되 stale로 표시한다. 화면은 최신이 아닐 수 있음을 알려야 한다.
 * load가 바뀌어도 다시 부르지 않는다(키가 같으면 같은 자원).
 */
export function useAsyncResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  refreshToken = 0,
) {
  const [state, setState] = useState<AsyncResource<T>>({ status: 'loading' });
  const [shownKey, setShownKey] = useState(key);
  const [attempt, setAttempt] = useState(0);
  const [refreshes, setRefreshes] = useState(0);
  if (shownKey !== key) {
    setShownKey(key);
    setState({ status: 'loading' });
  }
  const request = useEffectEvent(load);
  useEffect(() => {
    const controller = new AbortController();
    // 동기 예외도 오류로 보낸다.
    void (async () => {
      try {
        const data = await request(controller.signal);
        if (!controller.signal.aborted) {
          setState({ status: 'ready', data, stale: false });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setState((current) =>
          current.status === 'ready'
            ? { ...current, stale: true }
            : { status: 'error', error },
        );
      }
    })();
    return () => controller.abort();
  }, [key, attempt, refreshToken, refreshes]);
  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);
  const refresh = useCallback(() => setRefreshes((value) => value + 1), []);
  return { state, reload, refresh };
}
