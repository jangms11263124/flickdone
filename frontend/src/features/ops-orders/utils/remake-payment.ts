import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import { remakeChargeTotal } from '@/features/orders/utils/order-detail';

/**
 * 입금 확인할 미납 재제작 추가 청구(공급가 + 부가세 − 이미 입금된 재제작 대금). 응답 값으로만 계산한다.
 * 서버가 같은 식으로 계산하고(미납 = 청구 누계 + 부가세 누계 − 재제작 입금 합) 입금액이 이 값과 정확히 같을 때만 받는다.
 * 재제작이 여러 번이고 앞선 청구를 이미 받았다면 총 청구액이 아니라 남은 금액이다.
 */
export function unpaidRemakeKrw(order: Pick<OrderDetail, 'remakeCharge'>) {
  return Math.max(0, remakeChargeTotal(order) - order.remakeCharge.paidKrw);
}

/**
 * 재제작 추가 청구의 입금 확인 버튼을 보일지: 미납 청구가 있고(remakeCharge.pending), 취소 · 반려되지 않았고,
 * 주문 상세가 최신일 때. 서버도 같은 조건을 다시 확인한다(취소 · 반려는 409 INVALID_STATUS_TRANSITION, 미납 없음은 409 PAYMENT_ALREADY_CONFIRMED).
 * 주문 대금과 달리 주문 상태가 제작 대기가 아니어도 된다: 입금 확인은 다음 PRINTING을 허용할 뿐 상태를 바꾸지 않는다.
 */
export function shouldAskRemakePayment(
  order: Pick<OrderDetail, 'status' | 'remakeCharge'>,
  detailStale: boolean,
) {
  if (detailStale) return false;
  if (order.status === 'CANCELLED' || order.status === 'REJECTED') return false;
  return order.remakeCharge.pending;
}
