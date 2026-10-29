'use client';

import { useEffect, useState } from 'react';
import { fetchFileAnalysis, type FileAnalysis } from '../api/files-api';

/** 분석 중인 파일을 다시 보는 간격 (docs/api.md "분석이 QUEUED · RUNNING인 동안 3초마다") */
const POLL_MS = 3000;
/** 조회가 연달아 이만큼 실패하면 그 파일은 더 묻지 않는다 (삭제 · 권한 오류 등으로 계속 실패할 때) */
const MAX_FAILURES = 3;

function isSettled(analysis: FileAnalysis) {
  return analysis.status === 'SUCCEEDED' || analysis.status === 'FAILED';
}

/**
 * 파일마다 분석 상태 · 측정값을 가져오고, 끝날 때까지 3초마다 다시 본다.
 * 파일 목록이 바뀌면 처음부터 다시 가져온다. 아직 못 받은 파일은 analyses에 없고,
 * 조회가 MAX_FAILURES번 연달아 실패한 파일은 unavailable에 들어간다
 */
export function useFileAnalyses(fileIds: readonly string[]) {
  const [analyses, setAnalyses] = useState<Record<string, FileAnalysis>>({});
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const key = fileIds.join(',');

  useEffect(() => {
    const controller = new AbortController();
    const pending = new Set(key ? key.split(',') : []);
    const failures = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const results = await Promise.all(
        [...pending].map(async (fileId) => {
          try {
            return [
              fileId,
              await fetchFileAnalysis(fileId, controller.signal),
            ] as const;
          } catch {
            return [fileId, null] as const; // 다음 차례에 다시 본다
          }
        }),
      );
      if (controller.signal.aborted) return;
      setAnalyses((prev) => {
        const next = { ...prev };
        for (const [fileId, analysis] of results) {
          if (analysis) next[fileId] = analysis;
        }
        return next;
      });
      const answered: string[] = [];
      const givenUp: string[] = [];
      for (const [fileId, analysis] of results) {
        if (analysis) {
          answered.push(fileId);
          failures.delete(fileId);
          if (isSettled(analysis)) pending.delete(fileId);
          continue;
        }
        const count = (failures.get(fileId) ?? 0) + 1;
        failures.set(fileId, count);
        if (count >= MAX_FAILURES) {
          pending.delete(fileId);
          givenUp.push(fileId);
        }
      }
      if (answered.length > 0 || givenUp.length > 0) {
        setUnavailable((prev) => {
          const next = new Set(prev);
          for (const fileId of answered) next.delete(fileId);
          for (const fileId of givenUp) next.add(fileId);
          return next;
        });
      }
      if (pending.size > 0) timer = setTimeout(poll, POLL_MS);
    };

    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key]);

  return { analyses, unavailable };
}
