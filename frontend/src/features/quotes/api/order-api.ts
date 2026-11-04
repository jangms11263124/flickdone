import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

// 05-3 주문 확정에서만 쓴다. 07 주문 상세(치형)의 주문 API 모듈이 생기면 그쪽으로 옮긴다

export type CreateOrderRequest = ApiRequestBody<'/orders', 'post'>;
export type CreatedOrder = ApiResponse<'/orders', 'post'>;

/** 견적서 한 장을 주문으로 (POST /orders). 다시 보낼 때도 같은 Idempotency-Key를 넘긴다 */
export function createOrder(
  body: CreateOrderRequest,
  idempotencyKey: string,
): Promise<CreatedOrder> {
  return apiRequest<CreatedOrder>('/orders', {
    method: 'POST',
    body,
    idempotencyKey,
  });
}
