'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import { fetchFile, fetchFilePreviewUrl } from '@/features/files/api/files-api';
import type {
  FileAnalysis,
  FileDetails,
  FileDownloadUrl,
} from '@/features/files/api/files-api';
import type { ModelLoadFailure, ViewerModel } from '../types';

export type PreviewProblem =
  | 'waiting'
  | 'preview-not-ready'
  | 'deleted'
  | 'inaccessible'
  | 'invalid'
  | 'unsupported'
  | 'unavailable';
const MAX_ORIGINAL_PREVIEW_BYTES = 10 * 1024 * 1024;

type Loaded = {
  key: string;
  file: FileDetails | null;
  download: FileDownloadUrl | null;
  problem: PreviewProblem | null;
};
class PreviewError extends Error {
  constructor(readonly problem: PreviewProblem) {
    super(problem);
  }
}

/** 분석이 끝나면 원본 대신 생성된 미리보기 메시가 있는지 다시 확인합니다. 진행 중 매 poll마다 모델을 다시 열지 않습니다. */
export function previewRevision(analysis?: FileAnalysis): string {
  if (
    !analysis ||
    analysis.status === 'QUEUED' ||
    analysis.status === 'RUNNING' ||
    analysis.status === null
  )
    return 'pending';
  return JSON.stringify([
    analysis.status,
    analysis.attempts,
    analysis.failureReason,
    analysis.measuredTarget,
    analysis.repairStatus,
    analysis.computable,
    analysis.bboxMm,
  ]);
}

function problemOf(error: unknown): PreviewProblem {
  if (error instanceof PreviewError) return error.problem;
  if (isApiError(error)) {
    if (error.status === 410) return 'deleted';
    if ([401, 403, 404].includes(error.status)) return 'inaccessible';
    if (error.code === 'FILE_NOT_READY') return 'waiting';
  }
  return 'unavailable';
}

/** 파일·사용자별로 컴포넌트를 key로 재생성해 다른 소유자의 서명 URL을 재사용하지 않습니다. */
export function useFilePreview(
  fileId: string,
  label: string,
  revision: string,
) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([fileId, revision, attempt]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const renewed = useRef({ revision, used: false });
  const retry = useCallback(() => {
    renewed.current = { revision, used: false };
    setAttempt((value) => value + 1);
  }, [revision]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const file = await fetchFile(fileId, controller.signal);
        if (controller.signal.aborted) return;
        if (file.deletedAt) throw new PreviewError('deleted');
        if (file.kind !== 'MODEL' || !['STL', 'OBJ'].includes(file.format))
          throw new PreviewError('unsupported');
        if (file.status === 'INVALID') throw new PreviewError('invalid');
        if (file.status === 'UPLOADING') throw new PreviewError('waiting');
        const download = await fetchFilePreviewUrl(fileId, controller.signal);
        if (controller.signal.aborted) return;
        const expires = Date.parse(download.expiresAt);
        if (
          !Number.isFinite(expires) ||
          expires <= Date.now() ||
          !['PREVIEW', 'ORIGINAL'].includes(download.source)
        )
          throw new PreviewError('unavailable');
        // PREVIEW 요청도 서버 메시가 없으면 원본을 돌려줍니다. 큰 원본은 브라우저에서 열지 않습니다.
        if (
          download.source === 'ORIGINAL' &&
          file.sizeBytes !== null &&
          file.sizeBytes > MAX_ORIGINAL_PREVIEW_BYTES
        ) {
          setLoaded({
            key,
            file,
            download: null,
            problem: 'preview-not-ready',
          });
          return;
        }
        setLoaded({ key, file, download, problem: null });
        // 한 번 받은 URL은 영구 주소가 아닙니다. 만료 전 재발급하며 실패하면 수동 재시도를 제공합니다.
        timer = setTimeout(
          () => setAttempt((value) => value + 1),
          Math.min(
            Math.max(expires - Date.now() - 30_000, 10_000),
            10 * 60_000,
          ),
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        const problem = problemOf(error);
        setLoaded({ key, file: null, download: null, problem });
        if (problem === 'waiting')
          timer = setTimeout(() => setAttempt((value) => value + 1), 3000);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [fileId, key]);

  useEffect(() => {
    window.addEventListener('focus', retry);
    return () => window.removeEventListener('focus', retry);
  }, [retry]);

  const onLoadError = useCallback(
    (failedKey: string, reason: ModelLoadFailure) => {
      if (failedKey !== key || reason !== 'URL_REJECTED') return;
      if (renewed.current.revision === revision && renewed.current.used) return;
      renewed.current = { revision, used: true };
      setAttempt((value) => value + 1);
    },
    [key, revision],
  );

  const current = loaded?.key === key ? loaded : null;
  const file = current?.file ?? null;
  const download = current?.download ?? null;
  const model: ViewerModel = {
    key,
    label,
    url: download?.url ?? null,
    format:
      download?.source === 'PREVIEW' || file?.format !== 'OBJ' ? 'stl' : 'obj',
  };
  return { model, file, problem: current?.problem ?? null, retry, onLoadError };
}
