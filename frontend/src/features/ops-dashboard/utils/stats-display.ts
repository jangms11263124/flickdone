import type { OrderStatus } from '@/components/status/status-display';
import {
  opsOrdersHref,
  parseOpsOrderFilters,
} from '@/features/ops-orders/utils/ops-order-query';
import type { StatsSummary } from '../api/stats-api';

/** 진행 순서대로: 접수 → 제작 → 출고, 끝난 것(취소 · 반려)은 맨 뒤 */
export const DASHBOARD_STATUSES: readonly OrderStatus[] = [
  'RECEIVED',
  'REVIEWING',
  'QUEUED',
  'PRINTING',
  'COMPLETED',
  'SHIPPED',
  'CANCELLED',
  'REJECTED',
];

/**
 * 그 상태의 주문 목록 주소. 요약의 상태별 수는 납기와 무관한 전체 수라 납기 조건은 모두(ALL)로 맞춰
 * 누른 숫자와 목록 건수가 같게 한다
 */
export function ordersOfStatusHref(status: OrderStatus): string {
  return opsOrdersHref({
    ...parseOpsOrderFilters(new URLSearchParams()),
    status,
    due: 'ALL',
  });
}

/** 기간 안에 접수된 주문도 매출도 없다 */
export function isQuietPeriod(summary: StatsSummary): boolean {
  const { orderKrw, remakeKrw, refundKrw, netKrw } = summary.revenue;
  return (
    summary.orderCount === 0 &&
    [orderKrw, remakeKrw, refundKrw, netKrw].every((value) => value === 0)
  );
}

/** 지금 주문이 하나도 없다 (상태별 수가 모두 0) */
export function hasNoOrders(summary: StatsSummary): boolean {
  return Object.values(summary.statusCounts).every((count) => count === 0);
}
