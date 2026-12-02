'use client';

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

export type HistoryListState<P> =
  | { status: 'loading' }
  | { status: 'error' }
  /** loadedAt: 받은 시각. 유효기간처럼 시각에 따라 달라지는 문구를 렌더링 밖에서 정한 값으로 계산한다 */
  | { status: 'ready'; data: P; loadedAt: number };

/**
 * 08 목록 한 페이지를 불러온다. key(주소의 조건 · 페이지)가 바뀌면 앞 요청을 취소하고 처음부터 다시 부른다.
 * 실패하면 error, reload로 같은 조건을 다시 부른다(불러오는 중을 보인다).
 * refresh는 지금 목록을 둔 채 같은 조건을 다시 불러 바꿔 끼운다(견적 버리기 뒤). 그사이 조건이 바뀌면 결과를 버린다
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
  // refresh는 이펙트 밖(버튼 처리)에서 불러 이펙트 이벤트를 쓸 수 없다. 마지막 load를 따로 둔다
  const latestLoad = useRef(load);
  useLayoutEffect(() => {
    latestLoad.current = load;
  });
  // 조건이 바뀌거나 reload하면 늘어난다. 늦게 온 refresh 결과가 새 조건의 목록을 덮지 않게 한다
  const round = useRef(0);
  const refreshing = useRef<AbortController | null>(null);

  useEffect(() => {
    round.current += 1;
    refreshing.current?.abort();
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

  const refresh = useCallback(async () => {
    refreshing.current?.abort();
    const controller = new AbortController();
    refreshing.current = controller;
    const started = round.current;
    const current = () =>
      !controller.signal.aborted && started === round.current;
    try {
      const data = await latestLoad.current(controller.signal);
      if (current()) setState({ status: 'ready', data, loadedAt: Date.now() });
    } catch {
      if (current()) setState({ status: 'error' });
    }
  }, []);

  return { state, reload, refresh };
}
