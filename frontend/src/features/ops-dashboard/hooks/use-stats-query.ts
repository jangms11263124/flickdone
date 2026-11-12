'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { isApiError } from '@/lib/api';

export type StatsQueryState<T> =
  | { status: 'loading' }
  /** forbidden: 권한이 없다(403). invalid: 서버가 조건을 거절했다(400). 둘 다 다시 시도해도 같다 */
  | { status: 'error'; forbidden: boolean; invalid: boolean }
  | { status: 'ready'; data: T };

/**
 * 통계 조회 하나. `key`(조건)가 바뀌면 이전 요청을 취소하고 다시 조회하고, 응답은 요청한 조건과 같을 때만 쓴다.
 * `enabled`가 false면(조건이 틀림) 요청하지 않고 불러오는 중으로 둔다. `reload`는 같은 조건으로 다시 불러온다
 */
export function useStatsQuery<T>(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    attempt: number;
    state: StatsQueryState<T>;
  }>();
  const request = useEffectEvent(fetcher);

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

  const state: StatsQueryState<T> =
    result?.key === key && result.attempt === attempt
      ? result.state
      : { status: 'loading' };

  return { state, reload: () => setAttempt((value) => value + 1) };
}
