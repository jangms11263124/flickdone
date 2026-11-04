'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';

export type ReviewResourceState<T> =
  | { status: 'idle' | 'loading' | 'error' }
  | { status: 'ready'; data: T; loadedAt: number };

/** 목록 조건·선택이 바뀌면 앞 응답을 숨기고 취소한다. 취소를 무시한 지연 응답도 반영하지 않는다. */
export function useReviewResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<ReviewResourceState<T>>({
    status: key === null ? 'idle' : 'loading',
  });
  const [shownKey, setShownKey] = useState(key);
  const [attempt, setAttempt] = useState(0);
  if (shownKey !== key) {
    setShownKey(key);
    setState({ status: key === null ? 'idle' : 'loading' });
  }
  const request = useEffectEvent(load);
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    // 동기 예외도 오류 UI로 보낸다.
    void (async () => {
      try {
        const data = await request(controller.signal);
        if (!controller.signal.aborted)
          setState({ status: 'ready', data, loadedAt: Date.now() });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    })();
    return () => controller.abort();
  }, [key, attempt]);
  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);
  return { state, reload };
}
