'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  fetchFileAnalysis,
  type FileAnalysis,
} from '@/features/files/api/files-api';
import { isApiError } from '@/lib/api';
import type { ReviewQueueSource } from '../types';

const POLL_MS = 3000;
const MAX_READ_FAILURES = 3;

type RequestError = { message: string; blocked: boolean };
type Observation = { delay: number; refreshDetail: boolean };

function accessError(error: unknown) {
  if (!isApiError(error)) return null;
  if (error.status === 401) return '다시 로그인한 뒤 확인해주세요.';
  if (error.status === 403)
    return '이 파일의 분석을 확인하거나 요청할 권한이 없어요.';
  if (error.status === 404) return '분석할 모델 파일을 찾을 수 없어요.';
  if (error.status === 410)
    return '원본 파일이 삭제되어 다시 분석할 수 없어요.';
  return null;
}

/** 품목 카드의 key가 바뀌면 진행 중인 요청과 상태 조회를 정리한다. */
export function useReviewReanalysis(
  fileId: string,
  reanalyze: NonNullable<ReviewQueueSource['reanalyze']>,
  refresh: () => void,
) {
  const [result, setResult] = useState<FileAnalysis>();
  const [observation, setObservation] = useState<Observation | null>({
    delay: 0,
    refreshDetail: false,
  });
  const [sending, setSending] = useState(false);
  const [requestError, setRequestError] = useState<RequestError | null>(null);
  const [readError, setReadError] = useState<RequestError | null>(null);
  const request = useRef<AbortController | null>(null);
  const refreshDetail = useEffectEvent(refresh);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!observation) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let refreshOnEnd = observation.refreshDetail;

    async function read() {
      try {
        const latest = await fetchFileAnalysis(fileId, signal);
        if (signal.aborted) return;
        failures = 0;
        setResult(latest);
        if (latest.status === 'QUEUED' || latest.status === 'RUNNING') {
          refreshOnEnd = true;
          timer = setTimeout(read, POLL_MS);
          return;
        }
        setObservation(null);
        if (refreshOnEnd) refreshDetail();
      } catch (error) {
        if (signal.aborted) return;
        const message = accessError(error);
        if (!message && ++failures < MAX_READ_FAILURES) {
          timer = setTimeout(read, POLL_MS);
          return;
        }
        setReadError({
          message:
            message ?? '분석 상태를 불러오지 못했어요. 다시 확인해주세요.',
          blocked: Boolean(message),
        });
        setObservation(null);
        if (isApiError(error, 'FILE_DELETED')) refreshDetail();
      }
    }

    timer = setTimeout(read, observation.delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fileId, observation]);

  const checkAgain = () => {
    setReadError(null);
    setObservation({ delay: 0, refreshDetail: true });
  };

  const start = async () => {
    if (request.current || observation || requestError?.blocked || readError)
      return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setSending(true);
    setRequestError(null);
    try {
      const queued = await reanalyze(fileId, signal);
      if (signal.aborted) return;
      setResult(queued);
      setObservation({ delay: POLL_MS, refreshDetail: true });
      refresh();
    } catch (error) {
      if (signal.aborted) return;
      if (isApiError(error, 'ANALYSIS_IN_PROGRESS')) {
        setResult(
          (previous) =>
            previous && { ...previous, status: 'QUEUED', failureReason: null },
        );
        checkAgain();
        refresh();
        return;
      }
      const message = isApiError(error, 'ANALYSIS_NOT_RETRYABLE')
        ? '업로드가 끝난 원본 파일만 다시 분석할 수 있어요.'
        : accessError(error);
      setRequestError({
        message:
          message ??
          '재분석 요청을 확인하지 못했어요. 분석 상태를 확인해주세요.',
        blocked: Boolean(message),
      });
      if (isApiError(error, 'FILE_DELETED')) refresh();
      if (!message) checkAgain();
    } finally {
      request.current = null;
      if (!signal.aborted) setSending(false);
    }
  };

  return {
    result,
    checking: observation !== null,
    sending,
    requestError,
    readError,
    start,
    checkAgain,
  };
}
