'use client';

import { useEffect, useState } from 'react';
import { fetchPolicy, type Policy } from '../api/masters-api';

export type PolicyState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; policy: Policy };

/**
 * 현재 정책(GET /admin/policy)을 불러온다. 저장하면 응답으로 받은 새 정책을 `replace`로 바로 반영하고,
 * 버전 충돌이면 `reload`로 최신 정책을 다시 받는다.
 */
export function usePolicy() {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    attempt: number;
    state: PolicyState;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    fetchPolicy(controller.signal).then(
      (policy) => {
        if (!controller.signal.aborted) {
          setResult({ attempt, state: { status: 'ready', policy } });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ attempt, state: { status: 'error', error } });
        }
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const state: PolicyState =
    result?.attempt === attempt ? result.state : { status: 'loading' };

  return {
    state,
    reload: () => setAttempt((value) => value + 1),
    replace: (policy: Policy) =>
      setResult({ attempt, state: { status: 'ready', policy } }),
  };
}
