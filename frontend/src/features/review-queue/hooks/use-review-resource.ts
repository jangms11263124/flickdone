'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { reviewErrorKind, type ReviewErrorKind } from '../utils/review-error';

/**
 * 다른 운영자의 처리를 반영하는 시점: 탭이나 창으로 돌아왔을 때, 마지막 조회가 이 시간보다 오래됐으면 조용히 다시 조회한다.
 * 폴링은 쓰지 않는다. 사람이 보고 있지 않은 화면까지 계속 부르지 않고, 처리 폼을 열어 둔 채 화면이 바뀌는 일도 줄인다.
 */
export const REVIEW_REVALIDATE_AFTER_MS = 30_000;

export type ReviewResourceState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; kind: ReviewErrorKind }
  | {
      status: 'ready';
      data: T;
      loadedAt: number;
      /** 앞 응답을 그대로 둔 채 다시 조회하는 중 */
      refreshing: boolean;
      /** 다시 조회가 실패해 앞 응답을 계속 보여 주는 중 */
      stale: boolean;
    };

/**
 * 목록 조건·선택이 바뀌면 앞 응답을 숨기고 취소한다. 취소를 무시한 지연 응답도 반영하지 않는다.
 * - reload: 로딩 표시로 되돌리고 다시 조회한다(오류 재시도).
 * - refresh: 앞 응답을 그대로 보여 주며 조용히 다시 조회한다. 입력 중인 폼이 언마운트되지 않고,
 *   네트워크 오류면 앞 응답을 유지한 채 stale로 알린다. 401·403·404는 앞 응답을 믿을 수 없어 오류로 바꾼다.
 */
export function useReviewResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const [state, setState] = useState<ReviewResourceState<T>>({
    status: key === null ? 'idle' : 'loading',
  });
  const [shownKey, setShownKey] = useState(key);
  const [run, setRun] = useState({ count: 0, silent: false });
  if (shownKey !== key) {
    setShownKey(key);
    setState({ status: key === null ? 'idle' : 'loading' });
  }
  const request = useEffectEvent(load);
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    const { silent } = run;
    // 동기 예외도 오류 UI로 보낸다.
    void (async () => {
      try {
        const data = await request(controller.signal);
        if (!controller.signal.aborted)
          setState({
            status: 'ready',
            data,
            loadedAt: Date.now(),
            refreshing: false,
            stale: false,
          });
      } catch (error) {
        if (controller.signal.aborted) return;
        const kind = reviewErrorKind(error);
        setState((current) =>
          silent && kind === 'failed' && current.status === 'ready'
            ? { ...current, refreshing: false, stale: true }
            : { status: 'error', kind },
        );
      }
    })();
    return () => controller.abort();
  }, [key, run]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setRun((value) => ({ count: value.count + 1, silent: false }));
  }, []);
  const refresh = useCallback(() => {
    setState((current) => {
      if (current.status === 'ready')
        return { ...current, refreshing: true, stale: false };
      return current.status === 'idle' ? current : { status: 'loading' };
    });
    setRun((value) => ({ count: value.count + 1, silent: true }));
  }, []);

  // 진행 중인 갱신이 없을 때만 복귀 이벤트를 듣는다. 갱신이 끝나면 loadedAt이 바뀌어 다시 등록된다.
  const idleSince =
    state.status === 'ready' && !state.refreshing ? state.loadedAt : null;
  useEffect(() => {
    if (idleSince === null) return;
    const revalidate = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - idleSince >= REVIEW_REVALIDATE_AFTER_MS
      )
        refresh();
    };
    document.addEventListener('visibilitychange', revalidate);
    window.addEventListener('focus', revalidate);
    return () => {
      document.removeEventListener('visibilitychange', revalidate);
      window.removeEventListener('focus', revalidate);
    };
  }, [idleSince, refresh]);

  return { state, reload, refresh };
}
