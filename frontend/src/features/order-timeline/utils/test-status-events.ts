import type { OrderStatusEventPage, StatusEvent } from '../types';

/** 테스트용 상태 이벤트. 접수 직후 운영자 웹 요청처럼 반영된 이벤트가 기본이다. */
export function statusEvent(
  seq: number,
  patch: Partial<StatusEvent> = {},
): StatusEvent {
  return {
    seq,
    fromStatus: null,
    toStatus: 'RECEIVED',
    applied: true,
    notAppliedReason: null,
    isRollback: false,
    rollbackItemNos: null,
    reason: null,
    source: 'WEB',
    occurredAt: '2026-11-01T01:00:00Z',
    recordedAt: '2026-11-01T01:00:00Z',
    actorType: 'OPERATOR',
    fault: null,
    remakeChargeKrw: null,
    remakeDueDate: null,
    ...patch,
  };
}

export function statusEventPage(
  items: StatusEvent[],
  patch: Partial<Omit<OrderStatusEventPage, 'items'>> = {},
): OrderStatusEventPage {
  return { items, page: 1, size: 100, total: items.length, ...patch };
}
