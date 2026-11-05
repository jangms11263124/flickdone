'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { loadStatusEvents } from '../api/load-status-events';
import type { OrderTimelineSource, StatusEvent } from '../types';

export type StatusEventsState =
  { status: 'loading' | 'error' } | { status: 'ready'; events: StatusEvent[] };

/**
 * 주문의 상태 이력 전체. 주문이 바뀌면 앞 주문의 이력을 숨기고 이전 요청을 취소한다.
 * 취소를 무시한 지연 응답도 반영하지 않는다. source가 바뀌어도 다시 부르지 않는다(주문번호가 같으면 같은 이력).
 */
export function useOrderStatusEvents(
  source: OrderTimelineSource,
  orderNo: string,
) {
  const [state, setState] = useState<StatusEventsState>({ status: 'loading' });
  const [shownOrderNo, setShownOrderNo] = useState(orderNo);
  const [attempt, setAttempt] = useState(0);
  if (shownOrderNo !== orderNo) {
    setShownOrderNo(orderNo);
    setState({ status: 'loading' });
  }
  const load = useEffectEvent((signal: AbortSignal) =>
    loadStatusEvents(source, orderNo, signal),
  );
  useEffect(() => {
    const controller = new AbortController();
    // 동기 예외도 오류 화면으로 보낸다.
    void (async () => {
      try {
        const events = await load(controller.signal);
        if (!controller.signal.aborted) setState({ status: 'ready', events });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    })();
    return () => controller.abort();
  }, [orderNo, attempt]);
  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);
  return { state, reload };
}
