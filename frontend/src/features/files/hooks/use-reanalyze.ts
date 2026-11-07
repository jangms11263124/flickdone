'use client';

import { useRef, useState } from 'react';
import { reanalyzeFile } from '../api/files-api';
import { reanalyzeFailure } from '../utils/reanalyze-error-message';
import type { RestartAnalysis } from './use-file-analyses';

/** 다시 분석을 보내지 못해 보이는 문구. final이면 다시 눌러도 같아 버튼을 거둔다 */
export type ReanalyzeError = { message: string; final: boolean };

/**
 * 분석하지 못한 파일 다시 분석하기 (POST /files/{fileId}/reanalyze, docs/api.md 3장).
 * 받은 새 상태(QUEUED)는 restart로 분석 상태 조회에 넘겨 분석 중 안내로 바꾸고, 분석이 끝날 때까지 다시 묻게 한다.
 * 파일마다 한 번에 하나만 보낸다(누르는 동안 다시 누를 수 없음). 실패 문구는 파일마다 두고, 다시 보내면 지운다
 */
export function useReanalyze(
  restart: (fileId: string, next?: RestartAnalysis) => void,
) {
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<
    Readonly<Record<string, ReanalyzeError>>
  >({});
  // 다시 그리기 전에 두 번 눌려도 한 번만 보낸다
  const inFlight = useRef(new Set<string>());

  /** 보냈으면 true(버튼이 사라진다: 분석 중이 되거나 다시 할 수 없음). 다시 누를 수 있게 남으면 false */
  const reanalyze = async (fileId: string): Promise<boolean> => {
    if (inFlight.current.has(fileId)) return false;
    inFlight.current.add(fileId);
    setPending((previous) => new Set(previous).add(fileId));
    setErrors((previous) => {
      const next = { ...previous };
      delete next[fileId];
      return next;
    });
    let gone = true;
    try {
      restart(fileId, await reanalyzeFile(fileId));
    } catch (error) {
      const failure = reanalyzeFailure(error);
      if (failure.kind === 'analyzing') {
        restart(fileId, 'queued');
      } else {
        setErrors((previous) => ({
          ...previous,
          [fileId]: { message: failure.message, final: failure.final },
        }));
        if (failure.final) restart(fileId);
        else gone = false;
      }
    } finally {
      inFlight.current.delete(fileId);
      setPending((previous) => {
        const next = new Set(previous);
        next.delete(fileId);
        return next;
      });
    }
    return gone;
  };

  /** 그 파일의 실패 문구를 지운다 (다른 탭에서 다시 분석이 시작되는 등 상태가 바뀌었을 때) */
  const clear = (fileId: string) => {
    if (!(fileId in errors)) return;
    setErrors((previous) => {
      const next = { ...previous };
      delete next[fileId];
      return next;
    });
  };

  return { pending, errors, reanalyze, clear };
}
