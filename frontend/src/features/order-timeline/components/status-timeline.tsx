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
import { eventNotes, rollbackTag } from '../utils/status-event-display';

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
  upcomingLead,
  itemNames,
}: Readonly<{
  events: readonly StatusEvent[];
  audience: StatusAudience;
  /** 고객 화면의 지금 단계 이름 (order-timeline.tsx의 current) */
  current?: CurrentStep;
  /**
   * 있으면 남은 단계를 점선 줄 대신 이 말로 시작하는 한 문장으로 접는다(고객 화면 결제 전: '입금이 확인되면 … 순서로 진행해요').
   * 아직 시작하지 않은 단계 다섯 개가 첫 화면을 차지하지 않게 한다
   */
  upcomingLead?: string;
  /** 품목 번호 → 파일 이름. 고객 화면이 재제작 범위를 파일 이름으로 쓴다 (eventNotes) */
  itemNames?: ReadonlyMap<string, string>;
}>) {
  const all = buildTimeline(events);
  const upcoming = all.filter((node) => node.kind === 'upcoming');
  const folded = upcomingLead !== undefined && upcoming.length > 0;
  const nodes = folded ? all.filter((node) => node.kind === 'event') : all;
  return (
    <>
      <ol aria-label="주문 상태 타임라인" className="grid">
        {nodes.map((node, index) => {
          const next = nodes[index + 1];
          const event = node.kind === 'event' ? node.event : null;
          const status =
            node.kind === 'event' ? node.event.toStatus : node.status;
          const current = node.kind === 'event' && node.current;
          const notes = event ? eventNotes(event, audience, itemNames) : [];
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
                  className={cn(
                    'size-3 rounded-full',
                    dotClass(node, audience),
                  )}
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
                      {rollbackTag(audience)}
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
                  <p
                    key={note}
                    // 긴 파일 이름(재제작 범위)도 칸 안에서 줄을 바꾼다
                    className="text-caption text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    {note}
                  </p>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      {folded && (
        // 점 칸(1.5rem) + 간격(0.75rem)만큼 들여 단계 이름과 줄을 맞춘다
        <p className="pl-9 text-label text-muted-foreground">
          {upcomingLead}{' '}
          {upcoming
            .map((node) => orderStatusDisplay(node.status, audience).label)
            .join(' → ')}{' '}
          순서로 진행해요
        </p>
      )}
    </>
  );
}
