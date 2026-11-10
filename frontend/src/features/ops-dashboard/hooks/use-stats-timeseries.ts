'use client';

import { fetchStatsTimeseries } from '../api/stats-api';
import type { StatsTimeseriesQuery } from '../api/stats-api';
import { useStatsQuery } from './use-stats-query';

/** 추이 조회. 조건(기간·지표·단위)이 바뀌면 이전 요청을 취소하고 다시 조회한다 (useStatsQuery) */
export function useStatsTimeseries(
  query: StatsTimeseriesQuery,
  enabled = true,
) {
  return useStatsQuery(
    JSON.stringify(query),
    (signal) => fetchStatsTimeseries(query, signal),
    enabled,
  );
}
