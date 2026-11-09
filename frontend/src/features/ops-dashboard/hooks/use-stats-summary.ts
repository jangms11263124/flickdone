'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { isApiError } from '@/lib/api';
import { fetchStatsSummary, type StatsSummary } from '../api/stats-api';
import { statsQuery, type StatsRange } from '../utils/stats-range';

export type StatsSummaryState =
  | { status: 'loading' }
  /** forbidden: 권한이 없다(403). invalid: 서버가 기간을 거절했다(400). 둘 다 다시 시도해도 같다 */
  | { status: 'error'; forbidden: boolean; invalid: boolean }
  | { status: 'ready'; data: StatsSummary };

/**
 * 기간이 바뀌면 이전 요청을 취소하고 다시 조회한다. 응답은 요청한 기간과 같을 때만 쓴다.
 * `enabled`가 false면(기간 입력이 틀림) 요청하지 않고 불러오는 중으로 둔다
 */
export function useStatsSummary(range: StatsRange, enabled = true) {
  const key = JSON.stringify(statsQuery(range));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    attempt: number;
    state: StatsSummaryState;
  }>();
  const request = useEffectEvent((signal: AbortSignal) =>
    fetchStatsSummary(statsQuery(range), signal),
  );

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    request(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ key, attempt, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            key,
            attempt,
            state: {
              status: 'error',
              forbidden: isApiError(error) && error.status === 403,
              invalid: isApiError(error, 'VALIDATION_FAILED'),
            },
          });
      },
    );
    return () => controller.abort();
  }, [key, attempt, enabled]);

  const state: StatsSummaryState =
    result?.key === key && result.attempt === attempt
      ? result.state
      : { status: 'loading' };

  return { state, reload: () => setAttempt((value) => value + 1) };
}
