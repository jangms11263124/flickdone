'use client';

import { useId } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { useOrderStatusEvents } from '../hooks/use-order-status-events';
import type { OrderTimelineSource, StatusEvent } from '../types';
import { unappliedCount } from '../utils/order-timeline';
import {
  TIMELINE_LOADING_MESSAGE,
  TimelineEmpty,
  TimelineLoadError,
  TimelineLoading,
} from './order-timeline-states';
import { StatusHistoryTable } from './status-history-table';
import { StatusTimeline } from './status-timeline';

type OrderTimelineProps = {
  orderNo: string;
  /** 고객 화면(07)은 한글 상태와 글자 톤, 운영자 화면(10)은 상태 코드와 순번·기록 시각 */
  audience: StatusAudience;
  /** 상태 이력을 읽어 오는 경계. 49는 샘플, 실제 API는 58·65에서 잇는다 */
  source: OrderTimelineSource;
};

/**
 * 주문 상태 타임라인(진행 상황)과 상태 이력 표 (F3-03, F4-03). 고객 주문 상세(07)와 운영자 주문 상세(10)가 함께 쓴다.
 * 주문 상태 배지와 결제 정보는 주문 상세 쪽에서 보이고, 여기는 상태 이력만 다룬다.
 */
export function OrderTimeline({
  orderNo,
  audience,
  source,
}: OrderTimelineProps) {
  const { state, reload } = useOrderStatusEvents(source, orderNo);
  return (
    <div className="grid gap-8">
      <p role="status" className="sr-only">
        {state.status === 'loading' ? TIMELINE_LOADING_MESSAGE : ''}
      </p>
      {state.status === 'loading' && <TimelineLoading />}
      {state.status === 'error' && <TimelineLoadError onRetry={reload} />}
      {state.status === 'ready' &&
        (state.events.length === 0 ? (
          <TimelineEmpty />
        ) : (
          <TimelineContent events={state.events} audience={audience} />
        ))}
    </div>
  );
}

function TimelineContent({
  events,
  audience,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
}) {
  const timelineId = useId();
  const tableId = useId();
  const unapplied = unappliedCount(events);
  return (
    <>
      <section aria-labelledby={timelineId} className="grid gap-4">
        <h2 id={timelineId} className="text-title font-bold">
          진행 상황
        </h2>
        <StatusTimeline events={events} audience={audience} />
        {unapplied > 0 && (
          <p className="text-caption text-muted-foreground">
            주문 상태에 반영되지 않은 기록 {unapplied}건은 아래 상태 이력에서
            확인할 수 있어요.
          </p>
        )}
      </section>
      <section aria-labelledby={tableId} className="grid gap-4">
        <h2 id={tableId} className="text-title font-bold">
          상태 이력
        </h2>
        <StatusHistoryTable events={events} audience={audience} />
        <p className="text-caption text-muted-foreground">
          {audience === 'operator'
            ? '발생 시각은 실제로 일어난 때, 기록 시각은 서버에 저장된 때예요. 시각은 한국 시간이에요.'
            : '시각은 한국 시간이에요.'}
        </p>
      </section>
    </>
  );
}
