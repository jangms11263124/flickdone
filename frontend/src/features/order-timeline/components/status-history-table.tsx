import { ArrowRight } from 'lucide-react';
import { OrderStatusBadge } from '@/components/status/status-badge';
import type { StatusAudience } from '@/components/status/status-display';
import { Badge } from '@/components/ui/badge';
import { formatKstDateTime } from '@/lib/format';
import { formatKstShortDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { StatusEvent } from '../types';
import {
  actorDisplay,
  eventNotes,
  eventResultDisplay,
} from '../utils/status-event-display';

type RowProps = { event: StatusEvent; audience: StatusAudience };

/** 빈 칸. 운영자 화면은 '—'를 보이고, 고객 화면은 비워 둔다(읽기 프로그램에는 둘 다 '없음') */
function NoValue({ audience }: { audience: StatusAudience }) {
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

/** 고객 화면은 주문 상태에 그대로 반영된 기록에 '반영됨'을 붙이지 않는다. 반영되지 않음 · 되돌림만 알린다 */
function showsResult(event: StatusEvent, audience: StatusAudience) {
  return audience === 'operator' || !event.applied || event.isRollback;
}

/** 이전 상태 → 바뀐 상태. 첫 이벤트는 이전 상태가 없다(고객 화면은 바뀐 상태만) */
function StatusChange({ event, audience }: RowProps) {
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

function ResultBadge({ event, audience }: RowProps) {
  const result = eventResultDisplay(event, audience);
  return (
    <Badge tone={result.tone} icon={result.icon}>
      {result.label}
    </Badge>
  );
}

function Notes({ notes }: { notes: string[] }) {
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
 * 상태 이력(GET /orders/{orderNo}/status-events, seq 오름차순). 반영되지 않은 보고도 사유와 함께 모두 보인다.
 * 고객 화면은 시각·상태 변경·처리한 곳·내용(반영되지 않음 · 되돌림과 사유), 운영자 화면은 순번 · 서버 기록 시각 · 처리 결과를 더한다.
 * 카드 안에 놓이므로 표에 따로 테두리를 두지 않는다. 고객 화면은 좁으면(lg 미만) 표 대신 구분선 목록으로 바꾼다
 * (옆으로 밀어 보게 하지 않는다, docs/ui-rules.md 7.4)
 */
export function StatusHistoryTable({
  events,
  audience,
  itemNames,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
  /** 품목 번호 → 파일 이름(고객 화면 재제작 범위, eventNotes) */
  itemNames?: ReadonlyMap<string, string>;
}) {
  const operator = audience === 'operator';
  const headers = operator
    ? [
        '순번',
        '발생 시각',
        '기록 시각',
        '상태 변경',
        '처리 결과',
        '처리 주체',
        '사유·상세',
      ]
    : ['시각', '상태', '처리한 곳', '내용'];
  return (
    <>
      {!operator && (
        <StatusHistoryList
          events={events}
          audience={audience}
          itemNames={itemNames}
        />
      )}
      <div
        role="region"
        aria-label="주문 상태 이력 표"
        tabIndex={0}
        // relative: 표 안의 sr-only(절대 위치)가 가로 스크롤 칸 밖으로 새어 페이지를 넘치게 하지 않는다
        className={cn('relative overflow-x-auto', !operator && 'max-lg:hidden')}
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
              const occurred = (
                <time dateTime={event.occurredAt}>
                  {occurredText(event, audience)}
                </time>
              );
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
                  {operator ? (
                    <>
                      <th
                        scope="row"
                        className="py-4 pr-3 font-mono font-normal tabular-nums"
                      >
                        {event.seq}
                      </th>
                      <td className="px-3 py-4 whitespace-nowrap tabular-nums">
                        {occurred}
                      </td>
                      <td className="px-3 py-4 whitespace-nowrap tabular-nums">
                        <time dateTime={event.recordedAt}>
                          {formatKstDateTime(event.recordedAt)}
                        </time>
                      </td>
                    </>
                  ) : (
                    <th
                      scope="row"
                      className="py-4 pr-3 font-normal whitespace-nowrap tabular-nums"
                    >
                      {occurred}
                    </th>
                  )}
                  <td className="px-3 py-4">
                    <StatusChange event={event} audience={audience} />
                  </td>
                  {operator && (
                    <td className="px-3 py-4 whitespace-nowrap">
                      <ResultBadge event={event} audience={audience} />
                    </td>
                  )}
                  <td className="px-3 py-4 whitespace-nowrap">
                    {actorDisplay(event, audience)}
                  </td>
                  <td className="min-w-48 py-4 pl-3">
                    {/* 고객 화면은 처리 결과 칸이 없어 반영되지 않음 · 되돌림을 내용 맨 위에 둔다 */}
                    {!operator && showsResult(event, audience) && (
                      <ResultBadge event={event} audience={audience} />
                    )}
                    {notes.length > 0 && <Notes notes={notes} />}
                    {notes.length === 0 &&
                      (operator || !showsResult(event, audience)) && (
                        <NoValue audience={audience} />
                      )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** 고객 화면의 좁은 폭(lg 미만) 이력. 카드 안에서 줄마다 상자를 두지 않고 구분선으로 나눈다 (docs/ui-rules.md 4.4) */
function StatusHistoryList({
  events,
  audience,
  itemNames,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
  itemNames?: ReadonlyMap<string, string>;
}) {
  return (
    <ul
      aria-label="주문 상태 이력 목록"
      className="grid divide-y divide-border lg:hidden"
    >
      {events.map((event) => {
        const notes = eventNotes(event, audience, itemNames);
        return (
          <li
            key={event.seq}
            data-applied={event.applied}
            data-rollback={event.isRollback}
            className={cn(
              'grid gap-2 py-4 first:pt-0 last:pb-0',
              !event.applied && 'text-muted-foreground',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <time
                dateTime={event.occurredAt}
                className="text-label tabular-nums"
              >
                {occurredText(event, audience)}
              </time>
              {showsResult(event, audience) && (
                <ResultBadge event={event} audience={audience} />
              )}
            </div>
            <StatusChange event={event} audience={audience} />
            <p className="text-caption text-muted-foreground">
              {actorDisplay(event, audience)}
            </p>
            {notes.length > 0 && <Notes notes={notes} />}
          </li>
        );
      })}
    </ul>
  );
}
