'use client';

import { useParams } from 'next/navigation';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '@/components/status/status-badge';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { apiOrderTimelineSource } from '@/features/order-timeline/api/order-timeline-api';
import { OrderTimeline } from '@/features/order-timeline/components/order-timeline';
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
  useOrderPayments,
} from '../hooks/use-order-detail';
import { hasRemake } from '../utils/order-detail';
import { decodeOrderNo } from '../utils/order-route';
import { OrderAmountCard } from './order-amount-card';
import { OrderItemsCard } from './order-items-card';
import { OrderLoadError } from './order-load-error';
import { OrderPaymentCard } from './order-payment-card';
import { OrderRemakeCard } from './order-remake-card';

/**
 * 07 주문 상세 · 상태 추적 (F3-02, F3-03). 주문 상세 · 상태 이력 · 결제 내역을 실제 API로 읽는다.
 * 다른 운영자 · MES가 바꾼 상태를 알려 주는 신호(SSE)가 명세에 없어, 탭이 다시 보일 때 세 가지를 같은 때에 조용히 다시 받는다.
 * 고객 취소(F3-05)는 S15P31D110-59에서 붙인다.
 */
export function OrderDetail() {
  const { orderNo: segment } = useParams<{ orderNo: string }>();
  const orderNo = decodeOrderNo(segment);
  const refreshToken = useRevalidateOnFocus();
  const detail = useOrderDetail(orderNo, refreshToken);
  const payments = useOrderPayments(orderNo, refreshToken);
  const names = useCatalogNames();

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
      names={names}
      payments={payments.state}
      onRetryPayments={payments.reload}
      refreshToken={refreshToken}
    />
  );
}

function OrderDetailView({
  order,
  names,
  payments,
  onRetryPayments,
  refreshToken,
}: {
  order: OrderDetailData;
  names: CatalogNames | null;
  payments: AsyncResource<OrderPayment[]>;
  onRetryPayments: () => void;
  refreshToken: number;
}) {
  return (
    <div className="grid gap-6 py-6 md:py-8">
      <header className="grid gap-2">
        <h1 className="text-page">주문 상세</h1>
        <p className="text-body text-muted-foreground">
          <span className="font-mono whitespace-nowrap tabular-nums">
            {order.orderNo}
          </span>
          {' · '}
          <span className="tabular-nums">
            {formatKstDateTime(order.createdAt)}
          </span>{' '}
          주문
        </p>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label">
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">주문 상태</span>
            <OrderStatusBadge status={order.status} />
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">결제</span>
            <PaymentStatusBadge
              status={order.paymentStatus}
              orderStatus={order.status}
              remakePending={order.remakeCharge.pending}
            />
          </span>
        </p>
      </header>
      {/* grid-cols-1(= minmax(0,1fr)): 긴 내용이 있어도 열이 화면보다 넓어지지 않게 한다 */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <OrderTimeline
            orderNo={order.orderNo}
            audience="customer"
            source={apiOrderTimelineSource}
            refreshToken={refreshToken}
          />
          <OrderItemsCard items={order.items} names={names} />
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <OrderAmountCard order={order} />
          <OrderPaymentCard
            order={order}
            payments={payments}
            onRetry={onRetryPayments}
          />
          {hasRemake(order) && <OrderRemakeCard order={order} />}
        </div>
      </div>
    </div>
  );
}
