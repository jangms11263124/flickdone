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
 * 다시 분석을 보낸 파일의 다음 상태.
 * 분석 상태(POST reanalyze 응답)면 그 값을 보이고 3초 뒤부터 다시 묻는다.
 * 'queued'는 서버가 이미 분석 중이라고 했을 때(409 ANALYSIS_IN_PROGRESS): 측정값은 두고 분석 중으로 보이며 바로 다시 묻는다.
 * 없으면 화면 값은 그대로 두고 바로 다시 묻는다(대상 아님 · 하루 3번 초과 등으로 서버 상태가 화면과 다를 때)
 */
export type RestartAnalysis = FileAnalysis | 'queued' | undefined;

/** 서버가 분석 중이라고 한 파일: 분석이 끝날 때까지 실패 안내 · 다시 분석을 거둔다 */
function queuedFrom(analysis: FileAnalysis): FileAnalysis {
  return {
    ...analysis,
    status: 'QUEUED',
    failureReason: null,
    notice: null,
    canRetry: false,
  };
}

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
  // 지금 조회(effect)에 끝난 파일을 다시 넣는다. 조회가 없으면(꺼짐 · 파일 없음) 아무것도 하지 않는다
  const wake = useRef<(fileId: string, now: boolean) => void>(() => {});
  // 끝나지 않은 분석을 바로 다시 묻는다. 조회가 없으면 아무것도 하지 않는다
  const pollNow = useRef<() => void>(() => {});
  useEffect(() => {
    if (!enabled || !ids) return;
    const controller = new AbortController();
    const known = new Set(ids.split(','));
    const pending = new Set(known);
    const failures = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    // 묻는 중에 바로 물어 달라고 깨웠다. 이번 조회가 끝나면 기다리지 않고 묻는다
    let soon = false;
    // 몇 번째 조회인지와, 파일마다 다시 깨운 때의 조회 번호. 깨우기 전에 보낸 조회의 답(다시 분석 전 실패)은 버린다
    let round = 0;
    const woken = new Map<string, number>();
    async function poll() {
      timer = undefined;
      polling = true;
      const current = ++round;
      const answers = await Promise.all(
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
      polling = false;
      const results = answers.filter(
        (answer) => (woken.get(answer.fileId) ?? 0) < current,
      );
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
      const delay = soon ? 0 : POLL_MS;
      soon = false;
      if (pending.size) timer = setTimeout(() => void poll(), delay);
    }
    // 묻는 중이면 끝난 뒤 이어서, 기다리는 중이면 그 차례에 함께 묻는다. 바로 물어야 하면 기다림을 당긴다
    wake.current = (fileId, now) => {
      if (!known.has(fileId)) return;
      pending.add(fileId);
      failures.delete(fileId);
      woken.set(fileId, round);
      if (polling) {
        soon ||= now;
        return;
      }
      if (timer !== undefined && !now) return;
      clearTimeout(timer);
      timer = setTimeout(() => void poll(), now ? 0 : POLL_MS);
    };
    pollNow.current = () => {
      if (!pending.size) return;
      if (polling) {
        soon = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void poll(), 0);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      wake.current = () => {};
      pollNow.current = () => {};
    };
  }, [ids, key, enabled]);
  const refresh = useCallback(() => pollNow.current(), []);
  return {
    ...(loaded.key === key ? loaded : empty(key)),
    retry: () => setAttempt((value) => value + 1),
    /** 견적 변경 신호를 받았다: 끝나지 않은 분석을 바로 다시 묻는다 */
    refresh,
    /** 다시 분석을 보낸 파일을 다시 묻기 시작한다 (RestartAnalysis) */
    restart: (fileId: string, next?: RestartAnalysis) => {
      if (next !== undefined) {
        setLoaded((previous) => {
          if (previous.key !== key) return previous;
          const before = previous.analyses[fileId];
          const analysis =
            next === 'queued' ? before && queuedFrom(before) : next;
          if (!analysis) return previous;
          const unavailable = new Set(previous.unavailable);
          const inaccessible = new Set(previous.inaccessible);
          unavailable.delete(fileId);
          inaccessible.delete(fileId);
          return {
            key,
            analyses: { ...previous.analyses, [fileId]: analysis },
            unavailable,
            inaccessible,
          };
        });
      }
      wake.current(fileId, next === undefined || next === 'queued');
    },
  };
}
