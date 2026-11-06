'use client';

import { useEffect, useState } from 'react';
import {
  fetchPolicyVersions,
  fetchPolicyVersion,
  type PolicyVersions,
  type PolicyVersion,
} from '../api/policy-history-api';

type ReadState<T> =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; data: T };

export function usePolicyVersions(page: number) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    page: number;
    attempt: number;
    state: ReadState<PolicyVersions>;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    fetchPolicyVersions(page, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ page, attempt, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ page, attempt, state: { status: 'error', error } });
      },
    );
    return () => controller.abort();
  }, [page, attempt]);
  const state: ReadState<PolicyVersions> =
    result?.page === page && result.attempt === attempt
      ? result.state
      : { status: 'loading' };
  return { state, reload: () => setAttempt((value) => value + 1) };
}

export function usePolicyVersion(version: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    version: string;
    attempt: number;
    state: ReadState<PolicyVersion>;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    fetchPolicyVersion(version, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ version, attempt, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ version, attempt, state: { status: 'error', error } });
      },
    );
    return () => controller.abort();
  }, [version, attempt]);
  const state: ReadState<PolicyVersion> =
    result?.version === version && result.attempt === attempt
      ? result.state
      : { status: 'loading' };
  return { state, reload: () => setAttempt((value) => value + 1) };
}
