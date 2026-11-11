import { orderStatusTone } from '@/components/status/order-status-tone';
import {
  orderStatusDisplay,
  type OrderStatus,
  type StatusAudience,
} from '@/components/status/status-display';
import { formatKstDateTime } from '@/lib/format';
import { formatKstShortDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { CurrentStep, StatusEvent } from '../types';
import { buildTimeline, type TimelineNode } from '../utils/order-timeline';
import { eventNotes } from '../utils/status-event-display';

function dotClass(node: TimelineNode, audience: StatusAudience) {
  if (node.kind === 'upcoming') return 'border-2 border-input bg-card';
  if (node.current) {
    // 고객 화면은 07 제목 점과 같은 색(진행 중 파랑 · 출고 초록 · 취소 회색 · 반려 빨강)
    if (audience === 'customer') {
      const tone = orderStatusTone(node.event.toStatus);
      return cn(tone.dot, tone.ring);
    }
    return node.event.toStatus === 'REJECTED'
      ? 'bg-danger ring-4 ring-danger/30'
      : 'bg-primary ring-4 ring-primary/30';
  }
  // 고객 화면의 노랑은 고객이 할 일 · 곧 끝남에만 쓴다 (docs/ui-rules.md 5.1). 되돌림은 운영자 화면에서만 노랑
  return node.event.isRollback && audience === 'operator'
    ? 'bg-warning'
    : 'bg-muted-foreground';
}

/** '현재' 글자 색. 고객 화면은 점과 같은 색, 운영자 화면은 그대로 파랑 */
function currentAccent(status: OrderStatus, audience: StatusAudience) {
  return audience === 'customer'
    ? orderStatusTone(status).accent
    : 'text-primary';
}

/** 단계 이름. 고객 화면의 지금 단계는 주문 상세가 준 이름(목록 칩 · 제목과 같은 말)을 쓴다 */
function stepLabel(
  node: TimelineNode,
  audience: StatusAudience,
  current: CurrentStep | undefined,
) {
  const status = node.kind === 'event' ? node.event.toStatus : node.status;
  if (
    audience === 'customer' &&
    current &&
    node.kind === 'event' &&
    node.current &&
    status === current.status
  ) {
    return current.label;
  }
  return orderStatusDisplay(status, audience).label;
}

/**
 * 06 · 07의 진행 타임라인(docs/screens.md 5장 10번): 숫자 없이 점과 선, 시각이 붙는다.
 * 고객 화면 시각은 '11월 2일 12:10'(lib/format-date.ts), 운영자 화면은 '2026-11-02 12:10' 그대로다.
 * 반영된 이벤트만 발생 순서로 이어 보이고, 끝나지 않은 주문은 남은 단계가 점선·'예정'으로 뒤따른다.
 * 반영되지 않은 보고는 상태를 바꾸지 않았으므로 여기 없고 상태 이력 표에만 있다.
 */
export function StatusTimeline({
  events,
  audience,
  current: currentStep,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
  /** 고객 화면의 지금 단계 이름 (order-timeline.tsx의 current) */
  current?: CurrentStep;
}) {
  const nodes = buildTimeline(events);
  return (
    <ol aria-label="주문 상태 타임라인" className="grid">
      {nodes.map((node, index) => {
        const next = nodes[index + 1];
        const event = node.kind === 'event' ? node.event : null;
        const status =
          node.kind === 'event' ? node.event.toStatus : node.status;
        const current = node.kind === 'event' && node.current;
        const notes = event ? eventNotes(event, audience) : [];
        return (
          <li
            key={event ? event.seq : `upcoming-${status}`}
            aria-current={current ? 'step' : undefined}
            data-node={node.kind}
            className={cn(
              'relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3',
              next && 'pb-6',
            )}
          >
            <span aria-hidden="true" className="flex justify-center pt-1.5">
              <span
                className={cn('size-3 rounded-full', dotClass(node, audience))}
              />
            </span>
            {next && (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute top-6 bottom-0 left-3 -translate-x-1/2',
                  next.kind === 'upcoming'
                    ? 'w-0 border-l border-dashed border-input'
                    : 'w-px bg-border',
                )}
              />
            )}
            <div
              className={cn(
                'grid min-w-0 gap-1',
                node.kind === 'upcoming' && 'text-muted-foreground',
              )}
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span
                  className={cn(
                    'text-body',
                    current && 'font-bold',
                    current && status === 'REJECTED' && 'text-danger',
                  )}
                >
                  {stepLabel(node, audience, currentStep)}
                </span>
                {event?.isRollback && (
                  <span
                    className={cn(
                      'text-caption',
                      audience === 'operator'
                        ? 'text-warning'
                        : 'text-muted-foreground',
                    )}
                  >
                    재제작으로 되돌림
                  </span>
                )}
                {current && (
                  <span
                    className={cn(
                      'text-caption',
                      currentAccent(status, audience),
                    )}
                  >
                    현재
                  </span>
                )}
                {node.kind === 'upcoming' && (
                  <span className="text-caption">예정</span>
                )}
              </div>
              {event && (
                <time
                  dateTime={event.occurredAt}
                  className="text-caption text-muted-foreground tabular-nums"
                >
                  {audience === 'customer'
                    ? formatKstShortDateTime(event.occurredAt)
                    : formatKstDateTime(event.occurredAt)}
                </time>
              )}
              {notes.map((note) => (
                <p key={note} className="text-caption text-muted-foreground">
                  {note}
                </p>
              ))}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
