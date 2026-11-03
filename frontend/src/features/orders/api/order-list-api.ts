import { apiRequest } from '@/lib/api';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

export type OrderListQuery = ApiQuery<'/orders', 'get'>;
/** 회원(고객 · 직원) 응답. MES 응답은 결제 · 금액 칸이 없어 뺀다 (docs/api.md 7장 `GET /orders`) */
export type OrderListPage = Extract<
  ApiResponse<'/orders', 'get'>,
  { items: { chargeAmount: number }[] }
>;
export type OrderSummary = OrderListPage['items'][number];

/**
 * 주문 목록 (GET /orders). 고객은 내 주문만, 조건이 없으면 전체 상태 · 납기를 최신 주문순으로 준다.
 * 품목 · 연락처는 없고 요약만 온다 (docs/order-api-guide.md 3장)
 */
export function fetchOrders(
  query: OrderListQuery = {},
  signal?: AbortSignal,
): Promise<OrderListPage> {
  return apiRequest<OrderListPage>('/orders', { query, signal });
}
