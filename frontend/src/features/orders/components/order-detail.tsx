'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { customerOrderWords } from '@/components/status/status-display';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { apiOrderTimelineSource } from '@/features/order-timeline/api/order-timeline-api';
import { OrderTimeline } from '@/features/order-timeline/components/order-timeline';
import { RefreshFailedNotice } from '@/components/ui/refresh-failed-notice';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { useRevalidateOnFocus } from '@/shared/hooks/use-revalidate-on-focus';
import type {
  OrderDetail as OrderDetailData,
  OrderPayment,
} from '../api/order-detail-api';
import {
  useCatalogNames,
  useOrderDetail,
  useOrderExpectedDue,
  useOrderPayments,
} from '../hooks/use-order-detail';
import {
  orderPaymentSucceeded,
  orderSummaryText,
  remakeDepositAmount,
  shouldAskPayment,
} from '../utils/order-detail';
import {
  decodeOrderNo,
  ORDER_PLACED_PARAM,
  orderPath,
} from '../utils/order-route';
import { OrderAmountCard } from './order-amount-card';
import { OrderCancelAction } from './order-cancel-action';
import { OrderItemsCard } from './order-items-card';
import { OrderLoadError } from './order-load-error';
import { OrderPaymentCard } from './order-payment-card';
import { OrderRequoteAction } from './order-requote-action';
import { OrderRemakeCard } from './order-remake-card';
import { OrderShippingCard } from './order-shipping-card';
import { OrderStatusHeadline } from './order-status-headline';
import {
  OrderStatusSummary,
  type SummaryDeposit,
} from './order-status-summary';

/**
 * 07 주문 상세 · 상태 추적 (F3-02, F3-03). 주문 상세 · 상태 이력 · 결제 내역을 실제 API로 읽는다.
 * 다른 운영자 · MES가 바꾼 상태를 알려 주는 신호(SSE)가 명세에 없어, 탭이 다시 보일 때 세 가지를 같은 때에 조용히 다시 받는다.
 * 고객 취소(F3-05) 결과를 받은 뒤에도 같은 세 가지를 다시 받는다.
 * 주문 확정(05-3)에서 방금 주문하고 왔으면(?placed=1) 제목을 '주문했어요'로 한 번 보이고, 표시는 주소에서 바로 지워
 * 새로고침 · 다시 방문 · 뒤로 가기로 돌아왔을 때는 평소 제목('입금을 기다려요')이 된다.
 */
export function OrderDetail() {
  const { orderNo: segment } = useParams<{ orderNo: string }>();
  const orderNo = decodeOrderNo(segment);
  const names = useCatalogNames();
  const router = useRouter();
  const placedParam = useSearchParams().get(ORDER_PLACED_PARAM) !== null;
  useEffect(() => {
    if (placedParam) router.replace(orderPath(orderNo), { scroll: false });
  }, [placedParam, orderNo, router]);
  return (
    <OrderDetailSession
      key={orderNo}
      orderNo={orderNo}
      names={names}
      placed={placedParam}
    />
  );
}

function OrderDetailSession({
  orderNo,
  names,
  placed,
}: {
  orderNo: string;
  names: CatalogNames | null;
  /** 이 주문을 방금 주문하고 왔다. 주소에서 표시를 지운 뒤에도 이 화면에 있는 동안은 기억한다 */
  placed: boolean;
}) {
  const [justPlaced] = useState(placed);
  const focusToken = useRevalidateOnFocus();
  const [changes, setChanges] = useState(0);
  const refreshToken = focusToken + changes;
  const detail = useOrderDetail(orderNo, refreshToken);
  const payments = useOrderPayments(orderNo, refreshToken);

  if (detail.state.status === 'loading') {
    return (
      <p role="status" className="py-12 text-body text-muted-foreground">
        주문을 불러오는 중이에요
      </p>
    );
  }
  if (detail.state.status === 'error') {
    const { error } = detail.state;
    return (
      <OrderLoadError
        notFound={isApiError(error) && error.status === 404}
        onRetry={detail.reload}
      />
    );
  }
  return (
    <OrderDetailView
      order={detail.state.data}
      stale={detail.state.stale}
      names={names}
      payments={payments.state}
      onRefresh={detail.refresh}
      onRefreshOrder={() => setChanges((value) => value + 1)}
      onRetryPayments={payments.reload}
      onRefreshPayments={payments.refresh}
      refreshToken={refreshToken}
      justPlaced={justPlaced}
    />
  );
}

/** 예상 납기를 알릴 진행 중 상태(아직 보내지 않았고 다 만들지도 않음) */
const IN_PRODUCTION = new Set<OrderDetailData['status']>([
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
]);

function OrderDetailView({
  order,
  stale,
  names,
  payments,
  onRefresh,
  onRefreshOrder,
  onRetryPayments,
  onRefreshPayments,
  refreshToken,
  justPlaced,
}: {
  order: OrderDetailData;
  /** 주문 상세를 다시 받다 실패해 이 주문 정보가 최신이 아닐 수 있다 */
  stale: boolean;
  names: CatalogNames | null;
  payments: AsyncResource<OrderPayment[]>;
  onRefresh: () => void;
  onRefreshOrder: () => void;
  onRetryPayments: () => void;
  onRefreshPayments: () => void;
  refreshToken: number;
  justPlaced: boolean;
}) {
  const [cancelled, setCancelled] = useState(false);
  // 취소 응답에는 결제 상태가 없어 최신 상세가 올 때까지 결제 안내를 숨긴다.
  const awaitingCancellationRefresh = cancelled && order.status !== 'CANCELLED';
  const paymentStale = stale || awaitingCancellationRefresh;
  const askPayment = shouldAskPayment(order, payments, paymentStale);
  const status = cancelled ? 'CANCELLED' : order.status;
  // 예상 납기는 결제한 진행 중 주문의 한 줄에만 쓴다(결제 전에는 제작 기간, 끝난 주문 · 다 만든 주문은 날짜가 필요 없고,
  // 추가 결제를 기다리는 재제작은 그 결제가 할 일이라 날짜를 쓰지 않는다)
  const expectedDueDate = useOrderExpectedDue(
    order.orderNo,
    !cancelled &&
      order.paymentStatus === 'PAID' &&
      !order.remakeCharge.pending &&
      IN_PRODUCTION.has(status),
    refreshToken,
  );
  // 상세가 최신이 아니어도 결제 전으로 받았고 결제 기록도 없으면 입금을 기다리는 것으로 둔다(입금 안내만 숨긴다)
  const paymentAwaited =
    order.paymentStatus === 'UNPAID' && !orderPaymentSucceeded(payments);
  // 제목 · 진행 상황의 지금 단계가 목록 칩과 같은 낱말을 쓴다 (고객 상태 사전, docs/ui-rules.md 5.15)
  const words = customerOrderWords(status, {
    paymentAwaited,
    remakePending: order.remakeCharge.pending,
  });
  // 방금 주문했어도 그 사이 결제가 확인됐으면 지금 상황(입금을 확인했어요)을 보인다
  const placed = justPlaced && askPayment;
  // 재제작 추가 결제를 기다리면 그 금액과 계좌를 제목 아래에 둔다(주문 대금은 이미 결제해 askPayment가 꺼져 있다).
  // 상세가 최신이 아니거나 취소 응답 뒤면 이미 낸 돈을 다시 내라고 하지 않게 숨긴다
  const remakeDeposit =
    paymentStale || cancelled ? null : remakeDepositAmount(order);
  const deposit: SummaryDeposit | null = askPayment
    ? {
        kind: 'order',
        overdue: order.paymentOverdue === true,
        leadTimeBusinessDays: order.leadTimeBusinessDays,
      }
    : remakeDeposit !== null
      ? { kind: 'remake', dueDate: order.remakeCharge.dueDate }
      : null;
  // 결제 전 접수 주문: 아직 시작하지 않은 단계 다섯 줄 대신 한 문장으로 (진행 상황)
  const beforePayment =
    !awaitingCancellationRefresh && status === 'RECEIVED' && paymentAwaited;
  const itemNames = useMemo(
    () =>
      new Map(
        order.items.flatMap((item) =>
          item.fileName ? [[item.itemNo, item.fileName] as const] : [],
        ),
      ),
    [order.items],
  );
  // 결제 전에 결제 기록이 하나도 없으면 빈 결제 카드를 두지 않는다(받다 실패하면 다시 시도할 수 있게 카드를 둔다)
  const hidePayments =
    paymentAwaited && payments.status === 'ready' && payments.data.length === 0;
  // 취소 응답 뒤 최신 상세가 오기 전 · 예상 납기를 처음 받는 중에는 한 줄을 비운다(옛 상태 · 날짜 없는 문장이 잠깐 보였다 바뀌지 않게)
  const summary =
    awaitingCancellationRefresh || expectedDueDate === undefined
      ? null
      : orderSummaryText(
          order,
          askPayment,
          expectedDueDate,
          undefined,
          !paymentStale,
        );
  const summaryId = useId();
  return (
    <div className="grid gap-6 py-6 md:py-8">
      <header className="grid gap-2">
        {/* 고객이 07에서 가장 먼저 찾는 것은 지금 상태라 제목으로 크게 둔다 */}
        <OrderStatusHeadline
          status={status}
          text={words.headline}
          placed={placed}
          attention={askPayment && order.paymentOverdue === true}
          describedBy={summary ? summaryId : undefined}
        />
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-muted-foreground">
          {/* 고정폭 글꼴에서는 주문번호 첫 글자 O가 숫자 0처럼 보여 본문 글꼴로 둔다 */}
          <span className="whitespace-nowrap tabular-nums">
            {order.orderNo}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="tabular-nums">
              {/* 지난해 주문도 열리므로 연도까지 쓴다(진행 기록 시각과 달리) */}
              {formatKstDateTime(order.createdAt)}
            </span>{' '}
            주문
          </span>
          {/* 결제 상태는 제목 · 아래 한 줄(입금해주세요 · 환불했어요 …)과 결제 카드가 말해 배지를 되풀이하지 않는다
              (휴대폰에서 배지만 둘째 줄에 남거나 버튼처럼 보이지 않게, S15P31D110-348). 취소 응답 뒤 최신 상세를 기다릴 때만 글로 알린다 */}
          {awaitingCancellationRefresh && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-foreground">
                {stale ? '결제 확인 필요' : '결제 상태 확인 중'}
              </span>
            </>
          )}
        </p>
        <OrderStatusSummary
          textId={summaryId}
          text={summary}
          deposit={deposit}
        />
        {stale && (
          <RefreshFailedNotice
            message="최신 주문 정보를 확인하지 못했어요. 결제 상태가 바뀌었을 수 있어요."
            onRefresh={awaitingCancellationRefresh ? onRefreshOrder : onRefresh}
          />
        )}
      </header>
      {/* grid-cols-1(= minmax(0,1fr)): 긴 내용이 있어도 열이 화면보다 넓어지지 않게 한다 */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <OrderTimeline
            orderNo={order.orderNo}
            audience="customer"
            source={apiOrderTimelineSource}
            refreshToken={refreshToken}
            current={{ status, label: words.label }}
            upcomingLead={beforePayment ? '입금이 확인되면' : undefined}
            itemNames={itemNames}
          />
          <OrderItemsCard
            items={order.items}
            names={names}
            footerAction={
              order.items.length > 0 && (
                <OrderRequoteAction
                  orderNo={order.orderNo}
                  items={order.items}
                  quiet={beforePayment}
                />
              )
            }
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {/* 결제한 진행 중 주문은 희망 납기 곁에 예상 발송일을 둔다(제목 아래 한 줄과 같은 날짜) */}
          <OrderAmountCard
            order={order}
            audience="customer"
            expectedDueDate={expectedDueDate ?? null}
          />
          {!hidePayments && (
            <OrderPaymentCard
              order={order}
              payments={payments}
              detailStale={paymentStale}
              // 입금 계좌는 제목 아래(OrderStatusSummary)에 있어 결제 카드에서는 다시 보이지 않는다
              showPaymentGuide={false}
              onRetry={onRetryPayments}
              onRefresh={onRefreshPayments}
            />
          )}
          {/* 취소 · 반려된 주문은 보낼 물건이 없어 받는 곳을 보이지 않는다 */}
          {order.shipping &&
            order.status !== 'CANCELLED' &&
            order.status !== 'REJECTED' && (
              <OrderShippingCard shipping={order.shipping} />
            )}
          {/* 추가 청구도 새 납기도 없는 재제작(회사 사정)은 진행 상황 · 품목 줄이 말해 횟수만 있는 카드를 두지 않는다 */}
          {(order.remakeCharge.totalKrw > 0 ||
            order.remakeCharge.dueDate !== null) && (
            <OrderRemakeCard order={order} />
          )}
        </div>
      </div>
      <OrderCancelAction
        order={order}
        stale={stale}
        onRefreshOrder={onRefreshOrder}
        onCancelled={() => {
          setCancelled(true);
          onRefreshOrder();
        }}
      />
    </div>
  );
}
