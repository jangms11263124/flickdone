import { ArrowRight } from 'lucide-react';
import { OrderStatusBadge } from '@/components/status/status-badge';
import type { StatusAudience } from '@/components/status/status-display';
import { Badge } from '@/components/ui/badge';
import { formatKstDateTime } from '@/lib/format';
import { formatKstShortDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { StatusEvent } from '../types';
import { customerHistoryRows } from '../utils/order-progress';
import {
  actorDisplay,
  eventNotes,
  eventResultDisplay,
} from '../utils/status-event-display';

type RowProps = { event: StatusEvent; audience: StatusAudience };

/** 빈 칸. 운영자 화면은 '—'를 보이고, 고객 화면은 비워 둔다(읽기 프로그램에는 둘 다 '없음') */
function NoValue({ audience }: Readonly<{ audience: StatusAudience }>) {
  return (
    <span className="text-muted-foreground">
      {audience === 'operator' && <span aria-hidden="true">—</span>}
      <span className="sr-only">없음</span>
    </span>
  );
}

/** 발생 시각. 고객 화면은 '11월 2일 12:10', 운영자 화면은 '2026-11-02 12:10' */
function occurredText(event: StatusEvent, audience: StatusAudience) {
  return audience === 'customer'
    ? formatKstShortDateTime(event.occurredAt)
    : formatKstDateTime(event.occurredAt);
}

/** 이전 상태 → 바뀐 상태. 첫 이벤트는 이전 상태가 없다(고객 화면은 바뀐 상태만) */
function StatusChange({ event, audience }: Readonly<RowProps>) {
  if (!event.fromStatus && audience === 'customer') {
    return <OrderStatusBadge status={event.toStatus} audience={audience} />;
  }
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      {event.fromStatus ? (
        <OrderStatusBadge status={event.fromStatus} audience={audience} />
      ) : (
        <span className="text-muted-foreground">
          <span aria-hidden="true">—</span>
          <span className="sr-only">이전 상태 없음</span>
        </span>
      )}
      <ArrowRight
        role="img"
        aria-label="다음 상태로"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <OrderStatusBadge status={event.toStatus} audience={audience} />
    </div>
  );
}

function ResultBadge({ event, audience }: Readonly<RowProps>) {
  const result = eventResultDisplay(event, audience);
  return (
    <Badge tone={result.tone} icon={result.icon}>
      {result.label}
    </Badge>
  );
}

function Notes({ notes }: Readonly<{ notes: string[] }>) {
  return (
    <div className="grid gap-1 text-caption text-muted-foreground">
      {notes.map((note) => (
        <p key={note} className="[overflow-wrap:anywhere]">
          {note}
        </p>
      ))}
    </div>
  );
}

/**
 * 상태 이력(GET /orders/{orderNo}/status-events, seq 오름차순).
 * 운영자 화면은 반영되지 않은 보고도 사유와 함께 모두 보이고, 순번 · 서버 기록 시각 · 처리 결과 · 처리 주체를 둔다.
 * 고객 화면은 큰 단계에 들어온 때만 '시각 · 상태' 한 줄씩 둔다(CustomerHistory, QA 후속 2026-11-13).
 * 카드 안에 놓이므로 표에 따로 테두리를 두지 않는다
 */
export function StatusHistoryTable({
  events,
  audience,
  itemNames,
}: Readonly<{
  events: readonly StatusEvent[];
  audience: StatusAudience;
  /** 품목 번호 → 파일 이름(고객 화면 재제작 범위, eventNotes) */
  itemNames?: ReadonlyMap<string, string>;
}>) {
  if (audience === 'customer') {
    return <CustomerHistory events={events} itemNames={itemNames} />;
  }
  const headers = [
    '순번',
    '발생 시각',
    '기록 시각',
    '상태 변경',
    '처리 결과',
    '처리 주체',
    '사유·상세',
  ];
  return (
    <section
      aria-label="주문 상태 이력 표"
      tabIndex={0} // NOSONAR: 가로로 넘치는 표 상자는 키보드로 옆으로 밀어 볼 수 있게 포커스를 받아야 한다
      // relative: 표 안의 sr-only(절대 위치)가 가로 스크롤 칸 밖으로 새어 페이지를 넘치게 하지 않는다
      className="relative overflow-x-auto"
    >
      <table className="w-full text-left text-label">
        <caption className="sr-only">주문 상태 이력</caption>
        <thead className="border-b border-border text-muted-foreground">
          <tr>
            {headers.map((label) => (
              <th
                key={label}
                scope="col"
                className="px-3 py-3 font-medium whitespace-nowrap first:pl-0 last:pr-0"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {events.map((event) => {
            const notes = eventNotes(event, audience, itemNames);
            return (
              <tr
                key={event.seq}
                data-applied={event.applied}
                data-rollback={event.isRollback}
                className={cn(
                  'align-top',
                  !event.applied && 'text-muted-foreground',
                )}
              >
                <th
                  scope="row"
                  className="py-4 pr-3 font-mono font-normal tabular-nums"
                >
                  {event.seq}
                </th>
                <td className="px-3 py-4 whitespace-nowrap tabular-nums">
                  <time dateTime={event.occurredAt}>
                    {occurredText(event, audience)}
                  </time>
                </td>
                <td className="px-3 py-4 whitespace-nowrap tabular-nums">
                  <time dateTime={event.recordedAt}>
                    {formatKstDateTime(event.recordedAt)}
                  </time>
                </td>
                <td className="px-3 py-4">
                  <StatusChange event={event} audience={audience} />
                </td>
                <td className="px-3 py-4 whitespace-nowrap">
                  <ResultBadge event={event} audience={audience} />
                </td>
                <td className="px-3 py-4 whitespace-nowrap">
                  {actorDisplay(event, audience)}
                </td>
                <td className="min-w-48 py-4 pl-3">
                  {notes.length > 0 ? (
                    <Notes notes={notes} />
                  ) : (
                    <NoValue audience={audience} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/**
 * 고객 '자세한 이력' (QA 후속 2026-11-13): 큰 단계에 들어온 때만 '시각 · 상태' 한 줄씩(customerHistoryRows).
 * 두 칸뿐이라 휴대폰에서도 같은 표를 쓴다. 취소 · 진행 불가 · 다시 만들기 줄에만 사유 · 범위를 작게 붙인다
 */
function CustomerHistory({
  events,
  itemNames,
}: Readonly<{
  events: readonly StatusEvent[];
  itemNames?: ReadonlyMap<string, string>;
}>) {
  const rows = customerHistoryRows(events);
  return (
    <table className="w-full text-left text-label">
      <caption className="sr-only">주문 상태 이력</caption>
      <thead className="border-b border-border text-muted-foreground">
        <tr>
          <th scope="col" className="w-36 py-3 pr-3 font-medium">
            시각
          </th>
          <th scope="col" className="py-3 font-medium">
            상태
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {rows.map(({ event, label, withNotes }) => {
          const notes = withNotes
            ? eventNotes(event, 'customer', itemNames)
            : [];
          return (
            <tr key={event.seq} className="align-top">
              <th
                scope="row"
                className="py-3 pr-3 font-normal whitespace-nowrap tabular-nums"
              >
                <time dateTime={event.occurredAt}>
                  {occurredText(event, 'customer')}
                </time>
              </th>
              <td className="grid gap-1 py-3">
                <span className="font-semibold">{label}</span>
                {notes.length > 0 && <Notes notes={notes} />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
