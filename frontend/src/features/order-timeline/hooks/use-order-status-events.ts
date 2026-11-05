'use client';

import { useAsyncResource } from '@/shared/hooks/use-async-resource';
import { loadStatusEvents } from '../api/load-status-events';
import type { OrderTimelineSource, StatusEvent } from '../types';

export type StatusEventsState =
  | { status: 'loading' | 'error' }
  /** stale: 조용한 재조회가 실패해 이 이력이 최신이 아닐 수 있다 */
  | { status: 'ready'; events: StatusEvent[]; stale: boolean };

/**
 * 주문의 상태 이력 전체. 주문이 바뀌면 앞 주문의 이력을 숨기고 이전 요청을 취소한다(useAsyncResource).
 * source가 바뀌어도 다시 부르지 않는다(주문번호가 같으면 같은 이력).
 * refreshToken이 바뀌면 보이던 이력을 둔 채 조용히 다시 받고, 실패하면 stale로 알린다.
 */
export function useOrderStatusEvents(
  source: OrderTimelineSource,
  orderNo: string,
  refreshToken = 0,
) {
  const { state, reload, refresh } = useAsyncResource(
    orderNo,
    (signal) => loadStatusEvents(source, orderNo, signal),
    refreshToken,
  );
  const events: StatusEventsState =
    state.status === 'ready'
      ? { status: 'ready', events: state.data, stale: state.stale }
      : { status: state.status };
  return { state: events, reload, refresh };
}
