'use client';

import { useEffect, useState } from 'react';
import type { ModelJobPreviewUrls } from '../api/contract';
import { fetchModelJobPreviewUrls } from '../api/model-jobs-api';
import { previewErrorMessage } from '../utils/job-messages';

/** 서명 URL이 닫히기 이만큼 전에 다시 받는다 */
export const PREVIEW_REFRESH_MARGIN_MS = 30_000;
/** 만료 시각이 이미 지났거나 너무 가까워도 이 간격보다 자주 받지 않는다 */
const MIN_REFRESH_MS = 10_000;
/** 만료가 아주 멀어도 이만큼마다 받는다. 타이머 한도(약 24.8일)를 넘으면 곧바로 불려 계속 받게 된다 */
const MAX_REFRESH_MS = 10 * 60_000;

type Loaded = {
  jobId: string | null;
  urls: ModelJobPreviewUrls | null;
  error: string | null;
};

/**
 * 다 만든 작업의 미리보기 파일 주소 (계약 8장 제안 preview-url). 몇 분만 열리는 주소라 닫히기 전에 다시 받는다.
 * jobId가 null이면 부르지 않는다(뷰어가 없을 때 등). 다시 받다 실패해도 가진 주소는 남긴다
 */
export function useModelJobPreview(jobId: string | null) {
  const [loaded, setLoaded] = useState<Loaded>({
    jobId,
    urls: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  // 다른 작업으로 바뀌면 앞 작업의 주소를 쓰지 않는다 (렌더 중 상태 맞추기)
  if (loaded.jobId !== jobId) {
    setLoaded({ jobId, urls: null, error: null });
  }

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const urls = await fetchModelJobPreviewUrls(jobId, controller.signal);
        setLoaded({ jobId, urls, error: null });
        const wait =
          Date.parse(urls.expiresAt) - Date.now() - PREVIEW_REFRESH_MARGIN_MS;
        if (!Number.isNaN(wait)) {
          const ms = Math.min(Math.max(wait, MIN_REFRESH_MS), MAX_REFRESH_MS);
          timer = setTimeout(() => void load(), ms);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoaded((prev) => ({
          jobId,
          urls: prev.jobId === jobId ? prev.urls : null,
          error: previewErrorMessage(error),
        }));
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [jobId, attempt]);

  const current = loaded.jobId === jobId ? loaded : null;
  return {
    urls: current?.urls ?? null,
    error: current?.error ?? null,
    /** 오류 뒤 또는 뷰어가 주소를 열지 못했을 때(만료) 다시 받는다 */
    reload: () => setAttempt((n) => n + 1),
  };
}
