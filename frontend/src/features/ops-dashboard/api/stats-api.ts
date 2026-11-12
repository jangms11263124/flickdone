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

export type StatsTimeseriesQuery = ApiQuery<'/admin/stats/timeseries', 'get'>;
export type StatsTimeseries = ApiResponse<'/admin/stats/timeseries', 'get'>;

/**
 * 주문·매출 추이 (GET /admin/stats/timeseries). 운영자·관리자.
 * `metric`은 ORDERS(접수 건수) · REVENUE(순매출, 부가세 제외). `granularity`는 DAY(기본) · WEEK(월요일 시작) · MONTH.
 * `points`는 오래된 순이고 빈 구간은 0이다. 구간이 366개를 넘으면 400이다. 첫·끝 구간은 `from`~`to` 안의 값만 세므로
 * 같은 기간의 합은 요약(summary)의 접수 건수·순매출과 같다 (docs/api.md 9장)
 */
export function fetchStatsTimeseries(
  query: StatsTimeseriesQuery,
  signal?: AbortSignal,
): Promise<StatsTimeseries> {
  return apiRequest<StatsTimeseries>('/admin/stats/timeseries', {
    query,
    signal,
  });
}
