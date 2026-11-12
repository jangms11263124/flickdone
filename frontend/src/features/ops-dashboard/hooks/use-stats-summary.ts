'use client';

import { fetchStatsSummary } from '../api/stats-api';
import { statsQuery, type StatsRange } from '../utils/stats-range';
import { useStatsQuery } from './use-stats-query';

/**
 * 요약 조회. 기간이 바뀌면 이전 요청을 취소하고 다시 조회한다 (useStatsQuery).
 * `enabled`가 false면(기간 입력이 틀림) 요청하지 않는다
 */
export function useStatsSummary(range: StatsRange, enabled = true) {
  return useStatsQuery(
    JSON.stringify(statsQuery(range)),
    (signal) => fetchStatsSummary(statsQuery(range), signal),
    enabled,
  );
}
