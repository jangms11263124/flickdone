'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';

export type HistoryListState<P> =
  | { status: 'loading' }
  | { status: 'error' }
  /** loadedAt: 받은 시각. 유효기간처럼 시각에 따라 달라지는 문구를 렌더링 밖에서 정한 값으로 계산한다 */
  | { status: 'ready'; data: P; loadedAt: number };

/**
 * 08 목록 한 페이지를 불러온다. key(주소의 조건 · 페이지)가 바뀌면 앞 요청을 취소하고 처음부터 다시 부른다.
 * 실패하면 error, reload로 같은 조건을 다시 부른다
 */
export function useHistoryList<P>(
  key: string,
  load: (signal: AbortSignal) => Promise<P>,
) {
  const [state, setState] = useState<HistoryListState<P>>({
    status: 'loading',
  });
  const [attempt, setAttempt] = useState(0);
  // 조건이 바뀌면 앞 조건의 목록을 보이지 않는다. 렌더 중에 앞 key와 비교해 맞춘다
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setState({ status: 'loading' });
  }

  const request = useEffectEvent(load);
  useEffect(() => {
    const controller = new AbortController();
    request(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setState({ status: 'ready', data, loadedAt: Date.now() });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [key, attempt]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { state, reload };
}
