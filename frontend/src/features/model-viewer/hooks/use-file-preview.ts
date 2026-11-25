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
  | 'deleted'
  | 'inaccessible'
  | 'invalid'
  | 'unsupported'
  /** 고객이 직접 올리지 않은 파일인데 화면용 미리보기가 없음. 운영자가 다시 분석해야 생겨 다시 받아도 같다 (S15P31D110-452) */
  | 'previewMissing'
  | 'unavailable';
/** 만료 이만큼 전부터는 받은 주소를 낡은 것으로 보고 새로 받습니다. */
const RENEW_BEFORE_MS = 30_000;
/** 재발급할 때가 됐는지. 만료 시각을 읽지 못하면(NaN) 재발급한다 */
function renewDue(expiresAt: string) {
  const renewAt = Date.parse(expiresAt) - RENEW_BEFORE_MS;
  return Number.isNaN(renewAt) || renewAt <= Date.now();
}

/** 창으로 돌아왔을 때 다시 받아 볼 만한 문제. 준비 중(waiting)은 따로 3초마다 확인하고, 나머지는 다시 받아도 같습니다. */
const RETRY_ON_FOCUS: ReadonlySet<PreviewProblem> = new Set([
  'unavailable',
  'inaccessible',
]);

type Loaded = {
  key: string;
  /** 같은 파일·분석 결과인지. 주소만 새로 받는 동안 앞서 받은 모델을 그대로 보이는 데 씁니다. */
  base: string;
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
    // PREVIEW_PENDING(분석 중)은 FILE_NOT_READY로 와서 3초마다 다시 묻는다. 분석이 끝났는데 미리보기가 없으면 PREVIEW_UNAVAILABLE
    if (error.code === 'FILE_NOT_READY') return 'waiting';
    if (error.code === 'PREVIEW_UNAVAILABLE') return 'previewMissing';
  }
  return 'unavailable';
}

/** 파일·사용자별로 컴포넌트를 key로 재생성해 다른 소유자의 서명 URL을 재사용하지 않습니다. */
export function useFilePreview(
  fileId: string,
  label: string,
  revision: string,
) {
  // renew: 그려 둔 모델의 주소만 미리 바꾸는 요청. 그동안 모델과 시점을 그대로 둡니다.
  // 다시 불러오기 · 거절된 주소 · 준비 확인은 처음부터 다시 엽니다.
  const [request, setRequest] = useState({ attempt: 0, renew: false });
  const renewing = request.renew;
  const base = JSON.stringify([fileId, revision]);
  const key = JSON.stringify([fileId, revision, request.attempt]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const renewed = useRef({ revision, used: false });
  const next = useCallback(
    (renew: boolean) =>
      setRequest((value) => ({ attempt: value.attempt + 1, renew })),
    [],
  );
  const retry = useCallback(() => {
    renewed.current = { revision, used: false };
    next(false);
  }, [revision, next]);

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
        setLoaded({ key, base, file, download, problem: null });
        // 한 번 받은 URL은 영구 주소가 아닙니다. 만료 전 재발급하며 실패하면 수동 재시도를 제공합니다.
        // 같은 파일이면 뷰어는 이미 그린 모델과 시점을 그대로 둡니다(model.key가 바뀌지 않음).
        timer = setTimeout(
          () => next(true),
          Math.min(
            Math.max(expires - Date.now() - RENEW_BEFORE_MS, 10_000),
            10 * 60_000,
          ),
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        const problem = problemOf(error);
        // 그려 둔 모델의 주소를 미리 바꾸다 잠깐 실패한 것이면 모델을 안내로 덮지 않습니다. 삭제·권한 문제는 바로 알립니다.
        // 일시 오류(unavailable) 뒤에는 다음 갱신을 일부러 예약하지 않습니다. 실패가 이어질 때 계속 요청하지 않기 위해서입니다.
        // 모양은 이미 그려져 있어 주소가 필요 없고, 만료된 뒤 창으로 돌아오거나 다시 불러오기를 누르면 그때 받습니다.
        setLoaded((previous) =>
          renewing &&
          (problem === 'unavailable' || problem === 'waiting') &&
          previous?.base === base &&
          previous.download
            ? { ...previous, key }
            : { key, base, file: null, download: null, problem },
        );
        // 갱신 중이었으면 확인도 갱신으로 이어 가 그려 둔 모델과 시점을 그대로 둡니다.
        if (problem === 'waiting')
          timer = setTimeout(() => next(renewing), 3000);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [fileId, key, base, renewing, next]);

  // 주소만 새로 받는 동안에는 같은 파일·분석 결과로 받아 둔 모델을 그대로 보입니다.
  const current =
    loaded?.key === key ||
    (renewing && loaded?.base === base && loaded.download)
      ? loaded
      : null;
  const file = current?.file ?? null;
  const download = current?.download ?? null;
  const modelKey = JSON.stringify([
    fileId,
    revision,
    download?.source ?? null,
    download?.upAxis ?? null,
  ]);

  // 창으로 돌아올 때마다 다시 받으면 뷰어가 처음부터 다시 열립니다. 주소가 낡았거나 실패했을 때만 다시 받습니다.
  // 응답을 기다리는 중(settled 아님)이면 이미 받고 있으니 다시 보내지 않습니다.
  const settled = loaded?.key === key;
  const latest = useRef({ current, settled, retry });
  useEffect(() => {
    latest.current = { current, settled, retry };
  });
  useEffect(() => {
    function onFocus() {
      const { current: shown, settled: done, retry: reload } = latest.current;
      if (!shown || !done) return;
      if (shown.problem && RETRY_ON_FOCUS.has(shown.problem)) reload();
      else if (shown.download && renewDue(shown.download.expiresAt))
        next(true);
    }
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [next]);

  const onLoadError = useCallback(
    (failedKey: string, reason: ModelLoadFailure) => {
      if (failedKey !== modelKey || reason !== 'URL_REJECTED') return;
      if (renewed.current.revision === revision && renewed.current.used) return;
      renewed.current = { revision, used: true };
      next(false);
    },
    [modelKey, revision, next],
  );

  const model: ViewerModel = {
    key: modelKey,
    label,
    url: download?.url ?? null,
    format:
      download?.source === 'PREVIEW' || file?.format !== 'OBJ' ? 'stl' : 'obj',
    ...(download?.upAxis && { upAxis: download.upAxis }),
  };
  return {
    model,
    file,
    // PREVIEW는 분석 메시(mm), ORIGINAL은 원본 파일 단위다. 모델 위 점의 단위를 고르는 데 쓴다 (S15P31D110-427)
    source: download?.source ?? null,
    problem: current?.problem ?? null,
    retry,
    onLoadError,
  };
}
