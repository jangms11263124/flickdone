import type { OrderStatus } from '@/components/status/status-display';
import type { StatusEvent } from '../types';

/** 정상 진행 순서 (docs/erd.md 6.2). 취소·반려는 어느 단계에서든 여기서 벗어나는 끝 상태다. */
export const FORWARD_STATUSES: readonly OrderStatus[] = [
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
  'COMPLETED',
  'SHIPPED',
];
const FINAL_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'SHIPPED',
  'CANCELLED',
  'REJECTED',
]);

export type TimelineNode =
  | { kind: 'event'; event: StatusEvent; current: boolean }
  | { kind: 'upcoming'; status: OrderStatus };

/** 주문 상태를 실제로 바꾼 이벤트. 늦게 온 보고·중복 보고(applied=false)는 이력에만 남는다. */
export function appliedEvents(events: readonly StatusEvent[]) {
  return events.filter((event) => event.applied);
}

export function unappliedCount(events: readonly StatusEvent[]) {
  return events.length - appliedEvents(events).length;
}

/** 마지막으로 반영된 이벤트의 도착 상태. 반영된 이벤트가 없으면 null */
export function currentStatus(events: readonly StatusEvent[]) {
  const applied = appliedEvents(events);
  return applied.length > 0 ? applied[applied.length - 1].toStatus : null;
}

/**
 * 반영된 이벤트를 발생 순서대로 놓고, 끝나지 않은 주문이면 남은 정상 단계를 '예정'으로 뒤에 붙인다.
 * 재제작 되돌림은 지나온 단계를 지우지 않고 이벤트로 이어 붙는다(완료 → 제작 대기 → …).
 */
export function buildTimeline(events: readonly StatusEvent[]): TimelineNode[] {
  const applied = appliedEvents(events);
  const nodes: TimelineNode[] = applied.map((event, index) => ({
    kind: 'event',
    event,
    current: index === applied.length - 1,
  }));
  const current = currentStatus(events);
  if (current === null || FINAL_STATUSES.has(current)) return nodes;
  // 명세에 없는 상태가 오면 어디까지 왔는지 알 수 없어 예정 단계를 만들지 않는다
  const position = FORWARD_STATUSES.indexOf(current);
  if (position === -1) return nodes;
  const upcoming = FORWARD_STATUSES.slice(position + 1);
  return [
    ...nodes,
    ...upcoming.map((status): TimelineNode => ({ kind: 'upcoming', status })),
  ];
}
