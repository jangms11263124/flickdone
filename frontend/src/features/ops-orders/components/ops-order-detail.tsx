'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '@/components/status/status-badge';
import { Button } from '@/components/ui/button';
import { RefreshFailedNotice } from '@/components/ui/refresh-failed-notice';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { ModelPreviewDialog } from '@/features/model-viewer/components/model-preview-dialog';
import { OrderAmountCard } from '@/features/orders/components/order-amount-card';
import { OrderItemsCard } from '@/features/orders/components/order-items-card';
import { OrderPaymentCard } from '@/features/orders/components/order-payment-card';
import { OrderRemakeCard } from '@/features/orders/components/order-remake-card';
import {
  useCatalogNames,
  useOrderDetail,
  useOrderPayments,
} from '@/features/orders/hooks/use-order-detail';
import { hasRemake } from '@/features/orders/utils/order-detail';
import { decodeOrderNo } from '@/features/orders/utils/order-route';
import { apiOrderTimelineSource } from '@/features/order-timeline/api/order-timeline-api';
import { OrderTimeline } from '@/features/order-timeline/components/order-timeline';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { useRevalidateOnFocus } from '@/shared/hooks/use-revalidate-on-focus';
import { opsOrderReturnHref } from '../utils/ops-order-query';
import { OpsOrderCustomerCard } from './ops-order-customer-card';
import { OpsOrderReviewCard } from './ops-order-review-card';
import { OpsOrderTransition } from './ops-order-transition';
import { OpsProductionFileDownload } from './ops-production-file-download';
import { OpsPaymentConfirm } from './ops-payment-confirm';
import { OpsRefundComplete } from './ops-refund-complete';

/**
 * 10 운영자 주문 상세 조회 (F4-03). 주문 상세 · 상태 이력 · 결제 내역을 실제 API로 읽는다.
 * 고객 주문 상세(07, S15P31D110-58)의 조회 훅과 카드를 그대로 쓰고, 운영자만 보는 고객 정보 · 검토 정보 · 제작 지시를 더한다.
 * 다른 운영자 · MES가 바꾼 상태는 SSE가 없어, 탭이 다시 보일 때 세 가지를 같은 때에 조용히 다시 받는다.
 * 입금 확인(S15P31D110-71)과 환불 완료 기록(S15P31D110-73)은 결제 카드에서, 검토 시작 · 제작 대기 전환(S15P31D110-66)과 출력 · 제작 완료 · 출고(S15P31D110-67)는
 * "주문 처리" 카드에서 반려 · 취소(S15P31D110-68)와 함께 처리한다.
 */
export function OpsOrderDetail() {
  const { orderNo: segment } = useParams<{ orderNo: string }>();
  const orderNo = decodeOrderNo(segment);
  const params = useSearchParams();
  const returnHref = opsOrderReturnHref(params.get('returnTo'));
  const focusToken = useRevalidateOnFocus();
  // 이 화면에서 입금을 확인했거나 화면이 서버와 달랐다고 드러났을 때도 탭 재방문과 같은 조용한 재조회를 한다.
  // 둘 다 커지기만 하는 숫자라 합이 달라지면 주문 · 결제 · 이력이 같은 때에 다시 받아진다.
  const [changes, setChanges] = useState(0);
  const refreshToken = focusToken + changes;
  const detail = useOrderDetail(orderNo, refreshToken);
  const payments = useOrderPayments(orderNo, refreshToken);
  const names = useCatalogNames('ops');

  return (
    <>
      <PageHeader title="주문 상세" />
      <div className="grid gap-6 p-4 md:p-8">
        <Link
          href={returnHref}
          className="w-fit text-label underline underline-offset-4"
        >
          주문 목록으로
        </Link>
        <h2 className="font-mono text-section font-bold">{orderNo}</h2>
        {detail.state.status === 'loading' && (
          <output className="block">주문을 불러오는 중이에요.</output>
        )}
        {detail.state.status === 'error' &&
          (isApiError(detail.state.error) &&
          detail.state.error.status === 404 ? (
            <p role="alert">주문을 찾을 수 없어요.</p>
          ) : (
            <div role="alert" className="grid justify-items-start gap-4">
              <p>주문을 불러오지 못했어요.</p>
              <Button onClick={detail.reload}>다시 시도</Button>
            </div>
          ))}
        {detail.state.status === 'ready' && (
          <OpsOrderView
            order={detail.state.data}
            stale={detail.state.stale}
            names={names}
            payments={payments.state}
            onRefresh={detail.refresh}
            onRetryPayments={payments.reload}
            onRefreshPayments={payments.refresh}
            onChanged={() => setChanges((value) => value + 1)}
            refreshToken={refreshToken}
          />
        )}
      </div>
    </>
  );
}

/**
 * 품목 카드의 품목마다 붙는 3D 모델 보기 · 출력용 파일 받기 (OrderItemsCard itemAction).
 * 화면 컴포넌트 밖에서 만들어, 렌더할 때마다 새 컴포넌트를 정의하지 않는다
 */
const opsItemActions = (order: OrderDetail, onChanged: () => void) =>
  function itemActions(item: OrderDetail['items'][number]) {
    return (
      <div className="flex flex-wrap items-start gap-x-3">
        <div className="pt-1">
          <ModelPreviewDialog
            fileId={item.fileId}
            name={item.fileName ?? item.itemNo}
            title={`${item.itemNo} 3D 모델`}
            ariaLabel={`${item.itemNo} 3D 모델 보기`}
          />
        </div>
        <OpsProductionFileDownload
          order={order}
          item={item}
          onChanged={onChanged}
        />
      </div>
    );
  };

function OpsOrderView({
  order,
  stale,
  names,
  payments,
  onRefresh,
  onRetryPayments,
  onRefreshPayments,
  onChanged,
  refreshToken,
}: Readonly<{
  order: OrderDetail;
  /** 주문 상세를 다시 받다 실패해 이 주문 정보가 최신이 아닐 수 있다 */
  stale: boolean;
  names: CatalogNames | null;
  payments: AsyncResource<OrderPayment[]>;
  onRefresh: () => void;
  onRetryPayments: () => void;
  onRefreshPayments: () => void;
  /** 입금 확인 · 상태 전환처럼 이 화면에서 주문을 바꿨을 때 주문 · 결제 · 이력을 다시 받는다 */
  onChanged: () => void;
  refreshToken: number;
}>) {
  return (
    <div className="grid gap-6">
      <section
        aria-label="주문 요약"
        className="grid gap-3 rounded-card border border-border bg-card p-4"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-label">
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">주문 상태</span>
            <OrderStatusBadge status={order.status} audience="operator" />
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">결제</span>
            <PaymentStatusBadge
              status={order.paymentStatus}
              orderStatus={order.status}
              remakePending={order.remakeCharge.pending}
              audience="operator"
            />
          </span>
        </div>
        <p className="text-label text-muted-foreground tabular-nums">
          접수 {formatKstDateTime(order.createdAt)} · 상태 변경{' '}
          {formatKstDateTime(order.statusOccurredAt)}
        </p>
        {stale && (
          <RefreshFailedNotice
            message="최신 주문 정보를 확인하지 못했어요. 상태나 결제가 바뀌었을 수 있어요."
            onRefresh={onRefresh}
          />
        )}
      </section>
      {/* grid-cols-1(= minmax(0,1fr)): 긴 내용이 있어도 열이 화면보다 넓어지지 않게 한다 */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <OrderTimeline
            orderNo={order.orderNo}
            audience="operator"
            source={apiOrderTimelineSource}
            refreshToken={refreshToken}
          />
          <OrderItemsCard
            items={order.items}
            names={names}
            audience="operator"
            // 이름 옆 아이콘으로 고객 원본을 받는다. 아래 출력용 파일(제작용 mm)과 다르다 (5차 QA 24번)
            downloadable
            itemAction={opsItemActions(order, onChanged)}
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {order.customer && (
            <OpsOrderCustomerCard
              customer={order.customer}
              shipping={order.shipping}
            />
          )}
          <OpsOrderTransition
            order={order}
            detailStale={stale}
            onChanged={onChanged}
          />
          <OpsOrderReviewCard order={order} />
          <OrderAmountCard order={order} />
          <OrderPaymentCard
            order={order}
            payments={payments}
            detailStale={stale}
            onRetry={onRetryPayments}
            onRefresh={onRefreshPayments}
            audience="operator"
            actions={
              <>
                <OpsPaymentConfirm
                  order={order}
                  payments={payments}
                  detailStale={stale}
                  onChanged={onChanged}
                />
                <OpsPaymentConfirm
                  purpose="REMAKE"
                  order={order}
                  payments={payments}
                  detailStale={stale}
                  onChanged={onChanged}
                />
                <OpsRefundComplete
                  order={order}
                  payments={payments}
                  detailStale={stale}
                  onChanged={onChanged}
                />
              </>
            }
          />
          {hasRemake(order) && (
            <OrderRemakeCard order={order} audience="operator" />
          )}
        </div>
      </div>
    </div>
  );
}
