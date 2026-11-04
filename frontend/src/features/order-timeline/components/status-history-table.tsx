import { ArrowRight } from 'lucide-react';
import { OrderStatusBadge } from '@/components/status/status-badge';
import type { StatusAudience } from '@/components/status/status-display';
import { Badge } from '@/components/ui/badge';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { StatusEvent } from '../types';
import {
  actorDisplay,
  eventNotes,
  eventResultDisplay,
} from '../utils/status-event-display';

/**
 * 상태 이력 표(GET /orders/{orderNo}/status-events, seq 오름차순). 반영되지 않은 보고도 사유와 함께 모두 보인다.
 * 고객 화면은 시각·상태 변경·처리 결과·처리 주체·사유, 운영자 화면은 순번과 서버 기록 시각을 더한다.
 */
export function StatusHistoryTable({
  events,
  audience,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
}) {
  const operator = audience === 'operator';
  const headers = [
    ...(operator ? ['순번'] : []),
    '발생 시각',
    ...(operator ? ['기록 시각'] : []),
    '상태 변경',
    '처리 결과',
    '처리 주체',
    '사유·상세',
  ];
  return (
    <div
      role="region"
      aria-label="주문 상태 이력 표"
      tabIndex={0}
      // relative: 표 안의 sr-only(절대 위치)가 가로 스크롤 칸 밖으로 새어 페이지를 넘치게 하지 않는다
      className="relative overflow-x-auto rounded-card border border-border bg-card"
    >
      <table className="w-full text-left text-label">
        <caption className="sr-only">주문 상태 이력</caption>
        <thead className="border-b border-border bg-secondary text-muted-foreground">
          <tr>
            {headers.map((label) => (
              <th
                key={label}
                scope="col"
                className="px-4 py-3 font-medium whitespace-nowrap"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {events.map((event) => {
            const result = eventResultDisplay(event, audience);
            const notes = eventNotes(event, audience);
            const occurred = (
              <time dateTime={event.occurredAt}>
                {formatKstDateTime(event.occurredAt)}
              </time>
            );
            return (
              <tr
                key={event.seq}
                data-applied={event.applied}
                data-rollback={event.isRollback}
                className={cn(
                  'align-top hover:bg-secondary',
                  !event.applied && 'text-muted-foreground',
                )}
              >
                {operator ? (
                  <>
                    <th
                      scope="row"
                      className="px-4 py-4 font-mono font-normal tabular-nums"
                    >
                      {event.seq}
                    </th>
                    <td className="px-4 py-4 whitespace-nowrap tabular-nums">
                      {occurred}
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap tabular-nums">
                      <time dateTime={event.recordedAt}>
                        {formatKstDateTime(event.recordedAt)}
                      </time>
                    </td>
                  </>
                ) : (
                  <th
                    scope="row"
                    className="px-4 py-4 font-normal whitespace-nowrap tabular-nums"
                  >
                    {occurred}
                  </th>
                )}
                <td className="px-4 py-4">
                  <div className="flex items-center gap-2 whitespace-nowrap">
                    {event.fromStatus ? (
                      <OrderStatusBadge
                        status={event.fromStatus}
                        audience={audience}
                      />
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
                    <OrderStatusBadge
                      status={event.toStatus}
                      audience={audience}
                    />
                  </div>
                </td>
                <td className="px-4 py-4 whitespace-nowrap">
                  <Badge tone={result.tone} icon={result.icon}>
                    {result.label}
                  </Badge>
                </td>
                <td className="px-4 py-4 whitespace-nowrap">
                  {actorDisplay(event, audience)}
                </td>
                <td className="min-w-64 px-4 py-4">
                  {notes.length === 0 ? (
                    <span className="text-muted-foreground">
                      <span aria-hidden="true">—</span>
                      <span className="sr-only">없음</span>
                    </span>
                  ) : (
                    <div className="grid gap-1 text-caption text-muted-foreground">
                      {notes.map((note) => (
                        <p key={note}>{note}</p>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
