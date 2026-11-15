import {
  ApiError,
  NETWORK_ERROR,
  apiRequest,
  withGuestSession,
} from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

export type UploadUrlRequest = ApiRequestBody<'/files/upload-url', 'post'>;
export type UploadUrl = ApiResponse<'/files/upload-url', 'post'>;
export type UploadedFile = ApiResponse<'/files/{fileId}/complete', 'post'>;
export type FileAnalysis = ApiResponse<'/files/{fileId}/analysis', 'get'>;
export type ReanalyzedFile = ApiResponse<'/files/{fileId}/reanalyze', 'post'>;
export type FileDetails = ApiResponse<'/files/{fileId}', 'get'>;
export type RenamedFile = ApiResponse<'/files/{fileId}', 'patch'>;
export type FileDownloadUrl = ApiResponse<
  '/files/{fileId}/download-url',
  'get'
>;

/** 원본 형식·단위·삭제 상태. 파일 이름이나 서명 URL에서 형식을 추측하지 않습니다. */
export function fetchFile(
  fileId: string,
  signal?: AbortSignal,
): Promise<FileDetails> {
  return apiRequest<FileDetails>(`/files/${encodeURIComponent(fileId)}`, {
    signal,
  });
}

/** 회원 토큰 또는 기존 비회원 쿠키로 조회합니다. PREVIEW의 실제 형식은 항상 STL입니다. */
/**
 * 내 모델 파일 이름 바꾸기 (PATCH /files/{fileId}, 4차 QA 8번). name은 확장자를 뺀 이름이고 서버가 형식대로 확장자를 붙인다.
 * 견적 · 주문 상태와 상관없이 바뀌고, 그 파일을 쓰는 견적 · 주문 · 문서가 모두 새 이름을 읽는다
 */
export function renameFile(fileId: string, name: string) {
  return apiRequest<RenamedFile>(`/files/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    body: { name },
  });
}

export function fetchFilePreviewUrl(
  fileId: string,
  signal?: AbortSignal,
): Promise<FileDownloadUrl> {
  return apiRequest<FileDownloadUrl>(
    `/files/${encodeURIComponent(fileId)}/download-url`,
    {
      query: { purpose: 'PREVIEW' },
      signal,
    },
  );
}

/** 원본 다운로드용 서명 URL. 사양서에는 미리보기 목적을 보내지 않습니다. */
export function fetchFileDownloadUrl(
  fileId: string,
  signal?: AbortSignal,
): Promise<FileDownloadUrl> {
  return apiRequest<FileDownloadUrl>(
    `/files/${encodeURIComponent(fileId)}/download-url`,
    { signal },
  );
}

/** 분석 상태 · 측정값 (GET /files/{fileId}/analysis). 측정값은 mm, 아직 없으면 null */
export function fetchFileAnalysis(
  fileId: string,
  signal?: AbortSignal,
): Promise<FileAnalysis> {
  return apiRequest<FileAnalysis>(
    `/files/${encodeURIComponent(fileId)}/analysis`,
    { signal },
  );
}

/**
 * 분석하지 못한 파일을 다시 분석한다 (POST /files/{fileId}/reanalyze, 파일당 하루 3번).
 * 202로 새 작업(QUEUED)이 반영된 분석 상태를 돌려준다(GET analysis와 같은 형식)
 */
export function reanalyzeFile(
  fileId: string,
  signal?: AbortSignal,
): Promise<ReanalyzedFile> {
  return apiRequest<ReanalyzedFile>(
    `/files/${encodeURIComponent(fileId)}/reanalyze`,
    { method: 'POST', signal },
  );
}

/** 서명 URL로 저장소에 보내다 실패함. 저장소는 우리 API가 아니라 에러 본문이 없다 */
export const STORAGE_UPLOAD_FAILED = 'STORAGE_UPLOAD_FAILED';

/**
 * 업로드용 서명 PUT URL(5분) 받기 (POST /files/upload-url).
 * 로그인하지 않았으면 먼저 비회원 세션을 연다 — 업로드 URL 발급은 세션을 만들지 않는다 (docs/api.md 2장 비회원 세션)
 */
export function requestUploadUrl(
  body: UploadUrlRequest,
  signal?: AbortSignal,
): Promise<UploadUrl> {
  return withGuestSession(() =>
    apiRequest<UploadUrl>('/files/upload-url', {
      method: 'POST',
      body,
      signal,
    }),
  );
}

/** 업로드 완료 알리기 → 형식·크기 확인, MODEL이면 분석 시작 (POST /files/{fileId}/complete) */
export function completeUpload(
  fileId: string,
  signal?: AbortSignal,
): Promise<UploadedFile> {
  return apiRequest<UploadedFile>(
    `/files/${encodeURIComponent(fileId)}/complete`,
    { method: 'POST', signal },
  );
}

/**
 * 서명 URL로 저장소에 파일을 직접 올린다. 진행률을 보여 주려고 fetch 대신 XHR을 쓴다.
 * Content-Type은 서명에 고정된 값(upload-url 응답의 contentType)이어야 한다 (.stl·.obj는 File.type이 비어 있을 수 있음)
 */
export function putToStorage(
  { uploadUrl, contentType }: Pick<UploadUrl, 'uploadUrl' | 'contentType'>,
  file: Blob,
  {
    onProgress,
    signal,
  }: { onProgress?: (ratio: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('업로드를 멈췄어요.', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', abort);

    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(
          new ApiError(
            xhr.status,
            STORAGE_UPLOAD_FAILED,
            '파일을 저장소로 보내지 못했습니다.',
          ),
        );
      }
    };
    xhr.onerror = () => {
      done();
      reject(new ApiError(0, NETWORK_ERROR, '서버에 연결할 수 없습니다.'));
    };
    xhr.onabort = () => {
      done();
      reject(new DOMException('업로드를 멈췄어요.', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
