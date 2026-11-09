import { NETWORK_ERROR, isApiError } from '@/lib/api';
import {
  completeUpload,
  putToStorage,
  requestUploadUrl,
  type UploadedFile,
} from '../api/files-api';
import type { LengthUnit } from './model-file';

/** 저장 마무리(complete)가 일시적으로 실패했을 때 자동으로 다시 부르는 횟수 */
export const COMPLETE_RETRY_LIMIT = 3;

/** 다시 부르기 전에 기다리는 시간 (와이어프레임 14 "업로드 마무리 실패 · 3초 뒤 다시 시도해요") */
export const COMPLETE_RETRY_DELAY_MS = 3000;

/** sending: 저장소로 보내는 중 · finishing: 서버가 확인하는 중 · retrying: 확인이 실패해 다시 하기 전 */
export type UploadStage = 'sending' | 'finishing' | 'retrying';

export type UploadEvents = {
  onStage?: (stage: UploadStage) => void;
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
};

/** 저장 마무리를 다시 부르기 전에 기다린다. 업로드를 멈추면(signal) 기다리지 않고 AbortError로 끝난다 */
export function waitBeforeRetry(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('업로드를 멈췄어요.', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('업로드를 멈췄어요.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, COMPLETE_RETRY_DELAY_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 서버 · 저장소 호출과 기다리기. 시험에서 바꿔 끼운다 */
export type UploadDeps = {
  requestUploadUrl: typeof requestUploadUrl;
  putToStorage: typeof putToStorage;
  completeUpload: typeof completeUpload;
  waitBeforeRetry: typeof waitBeforeRetry;
};

const defaultDeps: UploadDeps = {
  requestUploadUrl,
  putToStorage,
  completeUpload,
  waitBeforeRetry,
};

/**
 * 같은 complete를 다시 부르면 되는 실패 (docs/api.md 3장): 서버가 롤백해 파일이 UPLOADING으로 남음(503·연결 끊김),
 * 또는 먼저 간 같은 요청이 아직 복사 중(409 FILE_NOT_READY. 끝나면 같은 응답을 준다)
 */
function isRetryableComplete(error: unknown) {
  return (
    isApiError(error, 'STORAGE_UNAVAILABLE') ||
    isApiError(error, 'FILE_NOT_READY') ||
    isApiError(error, NETWORK_ERROR)
  );
}

/** 올릴 파일 종류: 3D 모델(STL · OBJ) 또는 사양서(PDF · PNG · JPG) */
export type UploadKind = 'MODEL' | 'SPEC_DOC';

/**
 * 3D 모델 하나를 올린다: 서명 URL 받기 → 저장소 PUT → 완료 알리기 (docs/api.md 3장).
 * 완료 알리기가 일시적인 실패면 같은 파일로 다시 부르고, 서버가 올린 파일을 못 찾으면(UPLOAD_NOT_FOUND)
 * 서명 URL이 아직 유효할 때 같은 URL로 한 번 다시 보낸다. 그 밖의 실패는 그대로 던지고,
 * 고객이 다시 올리면 처음부터 새 파일로 시작한다 (남은 UPLOADING 파일은 서버가 1시간 뒤 정리)
 */
export function uploadModelFile(
  file: File,
  unit: LengthUnit,
  events: UploadEvents,
  deps: UploadDeps = defaultDeps,
): Promise<UploadedFile> {
  return uploadFile(file, { kind: 'MODEL', unit }, events, deps);
}

/**
 * 파일 하나를 올린다. 사양서(SPEC_DOC)도 같은 순서다(분석은 하지 않는다).
 * 단위는 업로드 요청에 꼭 들어가야 해 사양서는 MM으로 보낸다 (docs/api.md 3장 upload-url)
 */
export async function uploadFile(
  file: File,
  { kind, unit }: { kind: UploadKind; unit: LengthUnit },
  events: UploadEvents,
  deps: UploadDeps = defaultDeps,
): Promise<UploadedFile> {
  const { signal } = events;
  events.onStage?.('sending');
  const target = await deps.requestUploadUrl(
    { fileName: file.name, sizeBytes: file.size, kind, unit },
    signal,
  );
  const send = () =>
    deps.putToStorage(target, file, { onProgress: events.onProgress, signal });
  await send();

  events.onStage?.('finishing');
  let resent = false;
  for (let attempt = 1; ; attempt++) {
    try {
      return await deps.completeUpload(target.fileId, signal);
    } catch (error) {
      if (
        !resent &&
        isApiError(error, 'UPLOAD_NOT_FOUND') &&
        Date.now() < Date.parse(target.expiresAt)
      ) {
        resent = true;
        events.onStage?.('sending');
        await send();
        events.onStage?.('finishing');
        continue;
      }
      if (!isRetryableComplete(error) || attempt > COMPLETE_RETRY_LIMIT) {
        throw error;
      }
      events.onStage?.('retrying');
      await deps.waitBeforeRetry(signal);
      events.onStage?.('finishing');
    }
  }
}
