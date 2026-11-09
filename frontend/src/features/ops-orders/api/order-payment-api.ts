import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

type ConfirmPath = '/orders/{orderNo}/payments/confirm';

export type ConfirmOrderPaymentRequest = ApiRequestBody<ConfirmPath, 'post'>;
export type ConfirmedOrderPayment = ApiResponse<ConfirmPath, 'post'>;

/**
 * 입금 확인 (POST /orders/{orderNo}/payments/confirm). 운영자 · 관리자만.
 * 이 화면은 주문 대금(`purpose: 'ORDER'`)만 확인한다. 재제작 추가 청구(REMAKE) 입금은 S15P31D110-70이다.
 * 같은 입력을 다시 보낼 때는 같은 Idempotency-Key를 넘겨, 응답을 못 받은 요청이 두 번 기록되지 않게 한다.
 */
export function confirmOrderPayment(
  orderNo: string,
  body: ConfirmOrderPaymentRequest,
  idempotencyKey: string,
): Promise<ConfirmedOrderPayment> {
  return apiRequest<ConfirmedOrderPayment>(
    `/orders/${encodeURIComponent(orderNo)}/payments/confirm`,
    { method: 'POST', body, idempotencyKey },
  );
}

type RefundPath = '/orders/{orderNo}/payments/refund-complete';

export type CompleteOrderRefundRequest = ApiRequestBody<RefundPath, 'post'>;
export type CompletedOrderRefund = ApiResponse<RefundPath, 'post'>;

/**
 * 환불 완료 기록 (POST /orders/{orderNo}/payments/refund-complete). 운영자 · 관리자만.
 * 환불은 운영자가 화면 밖에서 먼저 하고, 이 요청은 끝난 환불의 금액 · 수단 · 시각을 기록할 뿐이다(서버가 송금하지 않는다).
 * 같은 입력을 다시 보낼 때는 같은 Idempotency-Key를 넘겨, 응답을 못 받은 요청이 두 번 기록되지 않게 한다.
 */
export function completeOrderRefund(
  orderNo: string,
  body: CompleteOrderRefundRequest,
  idempotencyKey: string,
): Promise<CompletedOrderRefund> {
  return apiRequest<CompletedOrderRefund>(
    `/orders/${encodeURIComponent(orderNo)}/payments/refund-complete`,
    { method: 'POST', body, idempotencyKey },
  );
}
