import { apiRequest } from '@/lib/api';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

export type StatsSummaryQuery = ApiQuery<'/admin/stats/summary', 'get'>;
export type StatsSummary = ApiResponse<'/admin/stats/summary', 'get'>;

/**
 * 주문 현황 요약 (GET /admin/stats/summary). 운영자·관리자.
 * 상태별 주문 수는 지금 상태(기간과 무관)이고, 접수 건수·매출은 `from`~`to`(KST 날짜, 포함) 기간 값이다.
 * 기간을 주지 않으면 이번 달 1일부터 오늘까지다. 매출은 부가세 제외 공급가다 (docs/api.md 9장)
 */
export function fetchStatsSummary(
  query: StatsSummaryQuery = {},
  signal?: AbortSignal,
): Promise<StatsSummary> {
  return apiRequest<StatsSummary>('/admin/stats/summary', { query, signal });
}
