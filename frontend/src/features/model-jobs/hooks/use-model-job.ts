'use client';

import { useCallback, useEffect, useState } from 'react';
import { isApiError } from '@/lib/api';
import {
  cancelModelJob,
  fetchModelJob,
  isFinished,
  openModelJobEvents,
  type ModelJob,
} from '../api/model-jobs-api';
import {
  cancelJobErrorMessage,
  loadJobErrorMessage,
} from '../utils/job-messages';

/** 이만큼 아무 이벤트(PING 포함)가 없으면 연결을 닫고 다시 연다 (서버 PING 30초, docs/api.md 14장 화면 규칙 ③) */
export const SILENCE_MS = 60_000;
/** 연결이 연달아 실패할 때 다시 여는 간격. 끝은 계속 그 간격 */
export const RECONNECT_MS = [1000, 3000, 10_000, 30_000];
/** 연달아 이만큼 실패하면 오류를 보인다 (뒤에서는 계속 다시 연다) */
const FAILURES_BEFORE_ERROR = 3;

type Tracked = {
  jobId: string | null;
  job: ModelJob | null;
  error: string | null;
};

/** 같은 작업이면 더 늦게 바뀐 쪽을 남긴다 (늦게 온 조회 응답이 취소 결과를 덮지 않게) */
function newer(prev: ModelJob | null, next: ModelJob): ModelJob {
  if (prev?.jobId !== next.jobId) return next;
  return Date.parse(prev.updatedAt) > Date.parse(next.updatedAt) ? prev : next;
}

/** 다시 열어도 풀리지 않는 실패: 없거나 남의 작업, 로그인 · 권한 */
function isFatal(error: unknown) {
  return (
    isApiError(error) &&
    (error.status === 404 || error.status === 401 || error.status === 403)
  );
}

/**
 * 작업 하나의 상태를 따라간다 (docs/api.md 14장 GET /model-jobs/{jobId}/events 화면 규칙).
 * ① 변경 신호를 먼저 열고 ② 열릴 때마다(다시 연결 포함) 조회하고 ③ 60초 동안 이벤트가 없으면 다시 열고
 * ④ 끝난 상태를 받으면 닫는다. MODEL_JOB_UPDATED를 받으면 다시 조회한다. 고정 간격 조회는 하지 않는다.
 * initial은 접수 응답처럼 이미 가진 작업이다(같은 jobId일 때만 쓴다)
 */
export function useModelJob(jobId: string | null, initial?: ModelJob | null) {
  const fallback = initial?.jobId === jobId ? initial : null;
  const [tracked, setTracked] = useState<Tracked>({
    jobId,
    job: fallback,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  // 다른 작업으로 바뀌면 처음부터 (렌더 중 상태 맞추기). 앞 작업의 그만두기 실패 문구도 지운다
  if (tracked.jobId !== jobId) {
    setTracked({ jobId, job: fallback, error: null });
    setCancelError(null);
  }
  const current = tracked.jobId === jobId ? tracked : null;
  const job = current?.job ?? null;
  const done = job !== null && isFinished(job);

  const apply = useCallback(
    (next: ModelJob) =>
      setTracked((prev) =>
        prev.jobId === next.jobId
          ? { ...prev, job: newer(prev.job, next), error: null }
          : prev,
      ),
    [],
  );

  useEffect(() => {
    if (!jobId || done) return;
    const controller = new AbortController();
    let stream: AbortController | null = null;
    let silence: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let fetchFailures = 0;

    const close = () => {
      controller.abort();
      stream?.abort();
      clearTimeout(silence);
      clearTimeout(reconnect);
      clearTimeout(again);
    };
    const showError = (error: unknown) =>
      setTracked((prev) =>
        prev.jobId === jobId
          ? { ...prev, error: loadJobErrorMessage(error) }
          : prev,
      );
    // 다시 열어도 풀리지 않는 실패는 알리고 닫는다 (retry로 다시 시작)
    const stop = (error: unknown) => {
      close();
      showError(error);
    };
    const backoff = (count: number) =>
      RECONNECT_MS[Math.min(count - 1, RECONNECT_MS.length - 1)];

    const refetch = async () => {
      clearTimeout(again);
      try {
        apply(await fetchModelJob(jobId, controller.signal));
        fetchFailures = 0;
      } catch (error) {
        if (controller.signal.aborted) return;
        if (isFatal(error)) {
          stop(error);
          return;
        }
        // 끝난 작업은 신호가 더 오지 않고 PING이 연결을 살려 두므로, 조회만 따로 다시 한다
        fetchFailures += 1;
        if (fetchFailures >= FAILURES_BEFORE_ERROR) showError(error);
        again = setTimeout(() => void refetch(), backoff(fetchFailures));
      }
    };

    const watchSilence = () => {
      clearTimeout(silence);
      silence = setTimeout(() => stream?.abort(), SILENCE_MS);
    };

    const schedule = (ms: number) => {
      if (controller.signal.aborted) return;
      clearTimeout(silence);
      clearTimeout(reconnect);
      reconnect = setTimeout(connect, ms);
    };

    const connect = () => {
      const own = new AbortController();
      stream = own;
      watchSilence();
      openModelJobEvents(jobId, {
        signal: own.signal,
        onOpen: () => {
          failures = 0;
          watchSilence();
          void refetch();
        },
        onEvent: (event) => {
          watchSilence();
          if (event.type === 'MODEL_JOB_UPDATED') void refetch();
        },
      })
        // 서버가 연결을 닫았으면 곧 다시 연다
        .then(() => schedule(RECONNECT_MS[0]))
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          // 무신호로 직접 닫은 연결은 바로 다시 연다
          if (own.signal.aborted) {
            schedule(0);
            return;
          }
          if (isFatal(error)) {
            stop(error);
            return;
          }
          failures += 1;
          if (failures >= FAILURES_BEFORE_ERROR) showError(error);
          schedule(backoff(failures));
        });
    };

    connect();
    return close;
  }, [jobId, done, attempt, apply]);

  /** 그만 만들기. 이미 끝난 작업이면(409) 오류 대신 지금 상태를 다시 받는다 */
  const cancel = useCallback(async (): Promise<boolean> => {
    if (!jobId) return false;
    setCanceling(true);
    setCancelError(null);
    try {
      apply(await cancelModelJob(jobId));
      return true;
    } catch (error) {
      if (isApiError(error, 'MODEL_JOB_FINISHED')) {
        await fetchModelJob(jobId).then(apply, () => undefined);
      } else {
        setCancelError(cancelJobErrorMessage(error));
      }
      return false;
    } finally {
      setCanceling(false);
    }
  }, [jobId, apply]);

  return {
    job,
    /** 조회 · 연결 오류. 없어진 작업이거나 연결이 연달아 실패했을 때 */
    error: current?.error ?? null,
    /** 오류를 지우고 처음부터 다시 연결한다 */
    retry: () => {
      setTracked((prev) => ({ ...prev, error: null }));
      setAttempt((n) => n + 1);
    },
    cancel,
    canceling,
    cancelError,
  };
}

export type TrackedModelJob = ReturnType<typeof useModelJob>;
