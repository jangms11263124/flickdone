'use client';

import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import type { StatusAudience } from '@/components/status/status-display';
import { RefreshFailedNotice } from '@/components/ui/refresh-failed-notice';
import { useOrderStatusEvents } from '../hooks/use-order-status-events';
import type { CurrentStep, OrderTimelineSource, StatusEvent } from '../types';
import { progressIndex, progressSteps } from '../utils/order-progress';
import { unappliedCount } from '../utils/order-timeline';
import { OrderProgressBar } from './order-progress-bar';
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
  /** 상태 이력을 읽어 오는 경계. 고객 화면은 apiOrderTimelineSource, 운영자 상세는 65에서 잇는다 */
  source: OrderTimelineSource;
  /** 바뀌면 보이던 이력을 둔 채 조용히 다시 받는다 (useRevalidateOnFocus) */
  refreshToken?: number;
  /**
   * 고객 화면: 주문 상세가 아는 지금 상태와 그 이름(목록 칩 · 제목과 같은 말, customerOrderWords).
   * 이력의 마지막 단계가 이 상태면 단계 이름 대신 이 이름을 쓴다(접수 → '입금 대기' · '입금 확인')
   */
  current?: CurrentStep;
  /** 고객 화면: 남은 단계를 이 말로 시작하는 한 문장으로 접는다 (StatusTimeline의 upcomingLead) */
  upcomingLead?: string;
  /** 고객 화면: 품목 번호 → 파일 이름(재제작 범위를 파일 이름으로 쓴다) */
  itemNames?: ReadonlyMap<string, string>;
};

const CARD = 'grid gap-4 rounded-card border border-border bg-card p-4';

/**
 * 주문 상태 타임라인(진행 상황)과 상태 이력 표 (F3-03, F4-03). 고객 주문 상세(07)와 운영자 주문 상세(10)가 함께 쓴다.
 * 주문 상태 배지와 결제 정보는 주문 상세 쪽에서 보이고, 여기는 상태 이력만 다룬다.
 */
export function OrderTimeline({
  orderNo,
  audience,
  source,
  refreshToken,
  current,
  upcomingLead,
  itemNames,
}: Readonly<OrderTimelineProps>) {
  const { state, reload, refresh } = useOrderStatusEvents(
    source,
    orderNo,
    refreshToken,
  );
  return (
    <div className="grid grid-cols-1 gap-6">
      <output className="sr-only">
        {state.status === 'loading' ? TIMELINE_LOADING_MESSAGE : ''}
      </output>
      {state.status === 'loading' && <TimelineLoading />}
      {state.status === 'error' && <TimelineLoadError onRetry={reload} />}
      {state.status === 'ready' && state.stale && (
        <RefreshFailedNotice
          message="최신 상태 이력을 확인하지 못했어요. 주문 상태가 바뀌었을 수 있어요."
          onRefresh={refresh}
        />
      )}
      {state.status === 'ready' &&
        (state.events.length === 0 ? (
          <TimelineEmpty />
        ) : (
          <TimelineContent
            events={state.events}
            audience={audience}
            current={current}
            upcomingLead={upcomingLead}
            itemNames={itemNames}
          />
        ))}
    </div>
  );
}

function TimelineContent({
  events,
  audience,
  current,
  upcomingLead,
  itemNames,
}: {
  events: readonly StatusEvent[];
  audience: StatusAudience;
  current?: CurrentStep;
  upcomingLead?: string;
  itemNames?: ReadonlyMap<string, string>;
}) {
  const unapplied = unappliedCount(events);
  return audience === 'customer' ? (
    <CustomerTimeline
      events={events}
      current={current}
      upcomingLead={upcomingLead}
      itemNames={itemNames}
    />
  ) : (
    <OperatorTimeline events={events} unapplied={unapplied} />
  );
}

/** 운영자 화면(10): 진행 상황과 상태 이력 표(순번 · 기록 시각 포함)를 따로 카드로 보인다 */
function OperatorTimeline({
  events,
  unapplied,
}: Readonly<{
  events: readonly StatusEvent[];
  unapplied: number;
}>) {
  const timelineId = useId();
  const tableId = useId();
  return (
    <>
      <section aria-labelledby={timelineId} className={CARD}>
        <h2 id={timelineId} className="text-title font-semibold">
          진행 상황
        </h2>
        <StatusTimeline events={events} audience="operator" />
        {unapplied > 0 && (
          <p className="text-caption text-muted-foreground">
            주문 상태에 반영되지 않은 기록 {unapplied}건은 아래 상태 이력에서
            확인할 수 있어요.
          </p>
        )}
      </section>
      <section aria-labelledby={tableId} className={CARD}>
        <h2 id={tableId} className="text-title font-semibold">
          상태 이력
        </h2>
        <StatusHistoryTable events={events} audience="operator" />
        <p className="text-caption text-muted-foreground">
          발생 시각은 실제로 일어난 때, 기록 시각은 서버에 저장된 때예요. 시각은
          한국 시간이에요.
        </p>
      </section>
    </>
  );
}

/**
 * 고객 화면(07): 타임라인과 상태 이력이 같은 일을 두 번 보여 줘서, 이력 표는 진행 상황 카드 안 '자세한 이력'으로 접어 둔다.
 * 반영되지 않은 기록이 있으면 그 안내가 접힌 이력을 가리킨다
 */
function CustomerTimeline({
  events,
  current,
  upcomingLead,
  itemNames,
}: Readonly<{
  events: readonly StatusEvent[];
  current?: CurrentStep;
  upcomingLead?: string;
  itemNames?: ReadonlyMap<string, string>;
}>) {
  const timelineId = useId();
  return (
    <section aria-labelledby={timelineId} className={CARD}>
      <h2 id={timelineId} className="text-title font-semibold">
        진행 상황
      </h2>
      {/* 다섯 칸 진행 바(QA 후속 2026-11-13). 취소 · 반려처럼 단계 밖으로 끝난 주문은 예전 목록으로 보인다 */}
      {current && progressIndex(current.status) >= 0 ? (
        <OrderProgressBar steps={progressSteps(current.status, events)} />
      ) : (
        <StatusTimeline
          events={events}
          audience="customer"
          current={current}
          upcomingLead={upcomingLead}
          itemNames={itemNames}
        />
      )}
      {/* 고객 '자세한 이력'은 반영된 큰 단계만 보여 반영되지 않은 기록 안내를 두지 않는다 (QA 후속 2026-11-13) */}
      <details className="group border-t border-border">
        <summary className="-mb-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 pt-2 text-label font-semibold text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          자세한 이력
          <ChevronDown
            aria-hidden="true"
            className="size-4 transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="grid gap-3 pt-4">
          {/* 고객 화면은 '시각은 한국 시간이에요'를 붙이지 않는다(QA 102). 운영 화면 상태 이력은 그대로 둔다 */}
          <StatusHistoryTable
            events={events}
            audience="customer"
            itemNames={itemNames}
          />
        </div>
      </details>
    </section>
  );
}
