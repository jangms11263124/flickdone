import type {
  OrderStatusEventPage,
  OrderTimelineSource,
  StatusEvent,
} from '../types';

/** GET /orders/{orderNo}/status-events의 size 최대값 */
export const STATUS_EVENT_PAGE_SIZE = 100;

export function toStatusEvent(
  event: OrderStatusEventPage['items'][number],
): StatusEvent {
  if ('actorType' in event) return event;
  return {
    ...event,
    actorType: null,
    fault: null,
    remakeChargeKrw: null,
    remakeDueDate: null,
  };
}

/** 타임라인은 현재 상태와 되돌림을 전체 이력에서 읽는다. 쪽 나누기 없이 끝까지 받아 seq 순으로 돌려준다. */
export async function loadStatusEvents(
  source: OrderTimelineSource,
  orderNo: string,
  signal: AbortSignal,
): Promise<StatusEvent[]> {
  const events: StatusEvent[] = [];
  for (let page = 1; ; page += 1) {
    const result = await source.events(
      orderNo,
      { page, size: STATUS_EVENT_PAGE_SIZE },
      signal,
    );
    events.push(...result.items.map(toStatusEvent));
    // 빈 쪽이 오면 total이 어긋나도 멈춘다.
    if (result.items.length === 0 || events.length >= result.total) break;
  }
  return events.sort((a, b) => a.seq - b.seq);
}
