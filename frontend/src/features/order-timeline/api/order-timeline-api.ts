import { apiRequest } from '@/lib/api';
import type { OrderStatusEventPage, OrderTimelineSource } from '../types';

/**
 * 실제 상태 이력 API (GET /orders/{orderNo}/status-events). seq 오름차순, 미반영 이벤트도 포함한다.
 * 고객은 내 주문만 보이고 남의 주문은 404다 (docs/order-api-guide.md 5장)
 */
export const apiOrderTimelineSource: OrderTimelineSource = {
  events(orderNo, { page, size }, signal) {
    return apiRequest<OrderStatusEventPage>(
      `/orders/${encodeURIComponent(orderNo)}/status-events`,
      { query: { page, size }, signal },
    );
  },
};
