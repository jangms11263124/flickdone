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
