import { useId, type ReactNode } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { Button } from '@/components/ui/button';
import { RefreshFailedNotice } from '@/components/ui/refresh-failed-notice';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import type { OrderDetail, OrderPayment } from '../api/order-detail-api';
import { DepositAccountBox } from './deposit-account';
import {
  paymentAmountText,
  paymentLabel,
  shouldAskPayment,
} from '../utils/order-detail';

/**
 * 결제와 환불 내역 (GET /orders/{orderNo}/payments, 최신순). 상세와 따로 받아 이것만 실패해도 주문은 보인다.
 * 결제 전이면 05-3과 같은 입금 계좌 상자(은행 · 예금주 · 계좌번호 · 복사 · 청구 금액)와 제작 시작 시점을 알린다(docs/screens.md 5장 11번).
 * 계좌는 depositAccount() 한 곳에서 읽는다(기업 계좌 전까지 시연용 더미 통장, 5차 QA). 입금 기한은 API에 없어 보이지 않는다.
 * 주문 상세를 최신으로 받지 못했거나 이미 결제 기록이 있으면 결제 안내를 숨겨, 결제한 고객이 다시 결제해야 한다고 오해하지 않게 한다.
 */
export function OrderPaymentCard({
  order,
  payments,
  detailStale,
  onRetry,
  onRefresh,
  audience = 'customer',
  actions,
  showPaymentGuide = true,
}: Readonly<{
  order: OrderDetail;
  /** 운영자 화면(10)은 고객용 결제 안내를 보이지 않는다 */
  audience?: StatusAudience;
  /** 제목 아래에 놓는 처리 영역. 운영자 화면의 입금 확인(S15P31D110-71)이 들어온다 */
  actions?: ReactNode;
  /** 결제 전 입금 안내를 이 카드에 보일지. 07은 제목 아래에 따로 두어 false로 넘긴다 */
  showPaymentGuide?: boolean;
  payments: AsyncResource<OrderPayment[]>;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  /** 처음 받기 실패의 다시 불러오기 */
  onRetry: () => void;
  /** 다시 받기 실패(stale)의 다시 확인하기 */
  onRefresh: () => void;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        결제
      </h2>
      {actions}
      {audience === 'customer' &&
        showPaymentGuide &&
        shouldAskPayment(order, payments, detailStale) && (
          <div className="grid gap-2 rounded-card bg-secondary p-3 text-label">
            <p>아래 계좌로 입금해주세요</p>
            <DepositAccountBox amount={order.chargeAmount} />
            <p className="text-muted-foreground">
              입금이 확인되면 제작을 시작해요
            </p>
          </div>
        )}
      {payments.status === 'ready' && payments.stale && (
        <RefreshFailedNotice
          message="최신 결제 내역을 확인하지 못했어요. 새 결제나 환불이 아직 안 보일 수 있어요."
          onRefresh={onRefresh}
        />
      )}
      <PaymentList payments={payments} onRetry={onRetry} audience={audience} />
    </section>
  );
}

function PaymentList({
  payments,
  onRetry,
  audience,
}: Readonly<{
  payments: AsyncResource<OrderPayment[]>;
  onRetry: () => void;
  audience: StatusAudience;
}>) {
  if (payments.status === 'loading') {
    return (
      <output className="block text-label text-muted-foreground">
        결제 내역을 불러오는 중이에요
      </output>
    );
  }
  if (payments.status === 'error') {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-danger"
      >
        <p>결제 내역을 불러오지 못했어요</p>
        <Button variant="soft" size="sm" onClick={onRetry}>
          다시 불러오기
        </Button>
      </div>
    );
  }
  if (payments.data.length === 0) {
    return (
      <p className="text-label text-muted-foreground">
        결제 내역이 아직 없어요
      </p>
    );
  }
  return (
    <ul className="grid divide-y divide-border">
      {payments.data.map((payment, index) => (
        <li
          key={`${index}-${payment.createdAt}-${payment.kind}-${payment.purpose}`}
          className={cn(
            'flex items-baseline justify-between gap-3 py-3 first:pt-0 last:pb-0',
            payment.status === 'FAILED' && 'text-muted-foreground',
          )}
        >
          <div className="grid min-w-0 gap-0.5">
            <p className="text-label">{paymentLabel(payment, audience)}</p>
            <p className="text-caption text-muted-foreground tabular-nums">
              {[payment.method, formatKstDateTime(payment.occurredAt)]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <span className="text-body whitespace-nowrap tabular-nums">
            {paymentAmountText(payment)}
          </span>
        </li>
      ))}
    </ul>
  );
}
