'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import { fetchFileAnalysis, type FileAnalysis } from '../api/files-api';

const POLL_MS = 3000;
const MAX_FAILURES = 3;
type Loaded = {
  key: string;
  analyses: Record<string, FileAnalysis>;
  unavailable: ReadonlySet<string>;
  inaccessible: ReadonlySet<string>;
};
const empty = (key: string): Loaded => ({
  key,
  analyses: {},
  unavailable: new Set(),
  inaccessible: new Set(),
});

/**
 * 파일 목록·사용자가 바뀌면 이전 값을 숨기고, 분석 종료 또는 권한 오류까지 3초마다 조회합니다.
 * refresh는 3초를 기다리지 않고 끝나지 않은 분석을 바로 다시 조회합니다(견적 변경 신호, 조회 중이면 끝난 뒤 한 번 더).
 */
export function useFileAnalyses(
  fileIds: readonly string[],
  scopeKey = '',
  enabled = true,
) {
  const ids = fileIds.join(',');
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([ids, scopeKey, enabled, attempt]);
  const [loaded, setLoaded] = useState<Loaded>(() => empty(key));
  const pollNow = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!enabled || !ids) return;
    const controller = new AbortController();
    const pending = new Set(ids.split(','));
    const failures = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let again = false;
    async function poll() {
      polling = true;
      clearTimeout(timer);
      const results = await Promise.all(
        [...pending].map(async (fileId) => {
          try {
            return {
              fileId,
              analysis: await fetchFileAnalysis(fileId, controller.signal),
              denied: false,
            };
          } catch (error) {
            return {
              fileId,
              analysis: null,
              denied:
                isApiError(error) &&
                [401, 403, 404, 410].includes(error.status),
            };
          }
        }),
      );
      if (controller.signal.aborted) return;
      const givenUp = new Set<string>();
      for (const result of results) {
        if (result.analysis) {
          failures.delete(result.fileId);
          if (['SUCCEEDED', 'FAILED'].includes(result.analysis.status ?? ''))
            pending.delete(result.fileId);
        } else {
          const count = (failures.get(result.fileId) ?? 0) + 1;
          failures.set(result.fileId, count);
          if (result.denied || count >= MAX_FAILURES) {
            pending.delete(result.fileId);
            givenUp.add(result.fileId);
          }
        }
      }
      setLoaded((previous) => {
        const current = previous.key === key ? previous : empty(key);
        const analyses = { ...current.analyses };
        const unavailable = new Set(current.unavailable);
        const inaccessible = new Set(current.inaccessible);
        for (const result of results) {
          if (result.analysis) {
            analyses[result.fileId] = result.analysis;
            unavailable.delete(result.fileId);
            inaccessible.delete(result.fileId);
          } else if (givenUp.has(result.fileId)) {
            delete analyses[result.fileId];
            unavailable.add(result.fileId);
            if (result.denied) inaccessible.add(result.fileId);
          }
        }
        return { key, analyses, unavailable, inaccessible };
      });
      polling = false;
      if (!pending.size) return;
      if (again) {
        again = false;
        void poll();
      } else {
        timer = setTimeout(() => void poll(), POLL_MS);
      }
    }
    pollNow.current = () => {
      if (controller.signal.aborted || !pending.size) return;
      if (polling) again = true;
      else void poll();
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      pollNow.current = () => undefined;
    };
  }, [ids, key, enabled]);
  const refresh = useCallback(() => pollNow.current(), []);
  return {
    ...(loaded.key === key ? loaded : empty(key)),
    retry: () => setAttempt((value) => value + 1),
    refresh,
  };
}
