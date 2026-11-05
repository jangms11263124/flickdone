import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';

type OrderDetailResponse = ApiResponse<'/orders/{orderNo}', 'get'>;
/** 회원(고객 · 직원) 응답. MES 응답은 금액 · 결제 칸이 없어 뺀다 (docs/order-api-guide.md 4장) */
export type OrderDetail = Extract<
  OrderDetailResponse,
  { chargeAmount: number }
>;
export type OrderItem = OrderDetail['items'][number];

export type OrderPaymentPage = ApiResponse<'/orders/{orderNo}/payments', 'get'>;
export type OrderPayment = OrderPaymentPage['items'][number];

/** GET /orders/{orderNo}/payments의 size 최대값. 한 주문의 결제 · 환불 기록은 이 안에 든다 */
export const PAYMENT_PAGE_SIZE = 100;

/**
 * 주문 상세 (GET /orders/{orderNo}). 고객은 내 주문만 보이고 남의 주문은 404다.
 * 품목은 구매할 때 복사한 제작 지시 스냅샷이다. 가격은 다시 계산하지 않고 응답 그대로 쓴다
 */
export async function fetchOrderDetail(
  orderNo: string,
  signal?: AbortSignal,
): Promise<OrderDetail> {
  const order = await apiRequest<OrderDetailResponse>(
    `/orders/${encodeURIComponent(orderNo)}`,
    { signal },
  );
  if (!('chargeAmount' in order)) {
    throw new Error('금액이 없는 주문 상세 응답은 이 화면에서 쓰지 않습니다.');
  }
  return order;
}

/** 결제 · 환불 내역 (GET /orders/{orderNo}/payments). 발생 시각 최신순 */
export async function fetchOrderPayments(
  orderNo: string,
  signal?: AbortSignal,
): Promise<OrderPayment[]> {
  const { items } = await apiRequest<OrderPaymentPage>(
    `/orders/${encodeURIComponent(orderNo)}/payments`,
    { query: { page: 1, size: PAYMENT_PAGE_SIZE }, signal },
  );
  return items;
}
