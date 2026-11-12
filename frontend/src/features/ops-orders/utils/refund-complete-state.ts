import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';

const isOrderPayment = (payment: OrderPayment) =>
  payment.kind === 'PAYMENT' &&
  payment.purpose === 'ORDER' &&
  payment.status === 'SUCCEEDED';

/**
 * 환불 완료를 기록할 수 있는 주문인가. 모두 만족해야 한다.
 * - 결제 상태가 환불 대기(REFUND_REQUESTED): 결제된 주문이 취소 · 반려될 때 생긴다 (docs/api.md 7장)
 * - 주문 상세를 최신으로 받았다(detailStale 아님): 다른 운영자가 이미 기록했을 수 있다
 * - 결제 내역에 성공한 주문 대금 환불이 없다: 상세가 환불 대기로 남아 있어도 환불 기록이 더 새롭다
 * 서버도 같은 조건을 다시 확인한다(REFUND_NOT_PENDING).
 */
export function shouldRecordRefund(
  order: Pick<OrderDetail, 'paymentStatus'>,
  payments: AsyncResource<OrderPayment[]>,
  detailStale: boolean,
) {
  if (order.paymentStatus !== 'REFUND_REQUESTED' || detailStale) return false;
  return !(
    payments.status === 'ready' &&
    payments.data.some(
      (payment) =>
        payment.kind === 'REFUND' &&
        payment.purpose === 'ORDER' &&
        payment.status === 'SUCCEEDED',
    )
  );
}

/**
 * 환불할 금액(고객이 결제한 주문 대금, 부가세 포함). 결제 내역을 받았고 성공한 주문 대금 결제가 하나일 때만 있다.
 * 없으면 안내에서 금액을 빼고, 맞는지는 서버가 판단한다.
 */
export function paidOrderAmount(
  payments: AsyncResource<OrderPayment[]>,
): number | null {
  if (payments.status !== 'ready') return null;
  const paid = payments.data.filter(isOrderPayment);
  return paid.length === 1 ? (paid[0]?.amountKrw ?? null) : null;
}
