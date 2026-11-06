import { apiRequest, openEventStream } from '@/lib/api';
import type { DraftQuote } from '@/features/quotes/api/quotes-api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';
import type {
  ModelInterpretRequest,
  ModelInterpretation,
  ModelJobAccepted,
  ModelJobCreateBody,
  ModelJobPreviewUrls,
  ModelJobProposedFields,
  QuoteItemFileReplace,
} from './contract';

/** 말로 만들기 작업 (docs/api.md 14장). 조회 · 접수 · 취소 응답이 같은 형식이다 */
export type ModelJob = ApiResponse<'/model-jobs/{jobId}', 'get'> &
  ModelJobProposedFields;
export type ModelJobCreate = ApiRequestBody<'/model-jobs', 'post'>;
export type ModelJobPlan = ModelJobCreate['plan'];
export type ModelJobOperation = NonNullable<ModelJobPlan['operations']>[number];
export type ModelJobStatus = ModelJob['status'];
export type ModelJobFailure = NonNullable<ModelJob['failure']>;
export type ModelJobResult = NonNullable<ModelJob['result']>;

/** 끝난 상태. 받으면 변경 신호 연결을 닫는다 */
export const FINISHED_STATUSES: readonly ModelJobStatus[] = [
  'SUCCEEDED',
  'FAILED',
  'CANCELED',
];

export function isFinished(job: Pick<ModelJob, 'status'>): boolean {
  return FINISHED_STATUSES.includes(job.status);
}

/** 확인한 계획으로 작업을 접수한다(202). 다시 보낼 때는 같은 키를 넘겨야 같은 작업을 돌려받는다 */
export function createModelJob(
  body: ModelJobCreateBody,
  idempotencyKey: string,
) {
  return apiRequest<ModelJob>('/model-jobs', {
    method: 'POST',
    body,
    idempotencyKey,
  });
}

export function fetchModelJob(jobId: string, signal?: AbortSignal) {
  return apiRequest<ModelJob>(`/model-jobs/${encodeURIComponent(jobId)}`, {
    signal,
  });
}

/** 끝나지 않은 내 작업. 없으면(204) null. 접수 응답을 놓친 화면이 작업 번호를 되찾는다 */
export async function fetchActiveModelJob(
  signal?: AbortSignal,
): Promise<ModelJob | null> {
  const job = await apiRequest<ModelJob | undefined>('/model-jobs/active', {
    signal,
  });
  return job ?? null;
}

/** 끝나지 않은 작업만 취소된다. 이미 끝났으면 409 MODEL_JOB_FINISHED */
export function cancelModelJob(jobId: string) {
  return apiRequest<ModelJob>(
    `/model-jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST' },
  );
}

/** 변경 신호 SSE. `MODEL_JOB_UPDATED`면 다시 조회하고, `PING`(30초마다)은 연결 감시에만 쓴다 */
export type ModelJobEvent = { type: 'MODEL_JOB_UPDATED' | 'PING' };

export function openModelJobEvents(
  jobId: string,
  handlers: {
    onOpen: () => void;
    onEvent: (event: ModelJobEvent) => void;
    signal: AbortSignal;
  },
) {
  return openEventStream(`/model-jobs/${encodeURIComponent(jobId)}/events`, {
    onOpen: handlers.onOpen,
    onMessage: (data) => {
      const event = parseEvent(data);
      if (event) handlers.onEvent(event);
    },
    signal: handlers.signal,
  });
}

function parseEvent(data: string): ModelJobEvent | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'type' in parsed &&
      (parsed.type === 'MODEL_JOB_UPDATED' || parsed.type === 'PING')
    ) {
      return { type: parsed.type };
    }
  } catch {
    // 모르는 형식은 건너뛴다
  }
  return null;
}

/**
 * 다 만든 결과(result.stl)를 내 MODEL 파일로 등록한다 (S15P31D110-175). 받은 fileId를 견적 품목으로 넣는다.
 * 02 입구 연결(S15P31D110-236) 전이라 입구는 개발 스위치를 켰을 때만 연다(model-jobs-flag.ts)
 */
export function acceptModelJob(jobId: string) {
  return apiRequest<ModelJobAccepted>(
    `/model-jobs/${encodeURIComponent(jobId)}/accept`,
    { method: 'POST' },
  );
}

/**
 * 견적 품목의 파일을 다 만든 결과 파일로 바꾼다 (BE 요청 제안, S15P31D110-235 '견적에 수정 N 쓰기').
 * 품목 번호 · 조건은 그대로 두고 다시 분석 · 계산한다. 아직 BE에 없어 개발 스위치를 켰을 때만 부른다
 */
export function replaceQuoteItemFile(
  quoteNo: string,
  itemNo: number,
  body: QuoteItemFileReplace,
) {
  return apiRequest<DraftQuote>(
    `/quotes/${encodeURIComponent(quoteNo)}/items/${itemNo}/file`,
    { method: 'PUT', body },
  );
}

/** 미리보기 파일 서명 URL (S15P31D110-175). 5분짜리라 expiresAt 전에 다시 받는다(useModelJobPreview) */
export function fetchModelJobPreviewUrls(jobId: string, signal?: AbortSignal) {
  return apiRequest<ModelJobPreviewUrls>(
    `/model-jobs/${encodeURIComponent(jobId)}/preview-url`,
    { signal },
  );
}

/**
 * 문장 해석 `POST /model-jobs/interpret` (S15P31D110-177로 BE에 있음, 요청 `{ text, sourceFileId }`).
 * 결과 등록 · 미리보기 주소가 아직 없어 입구를 막아 둔 동안(model-jobs-flag.ts)은 개발 스위치를 켰을 때만 부른다.
 * 다 만든 결과를 고칠 때 보내는 sourceJobId(계약 8.2)는 S15P31D110-178로 BE가 받는다
 */
export function interpretModelText(
  body: ModelInterpretRequest,
  signal?: AbortSignal,
) {
  return apiRequest<ModelInterpretation>('/model-jobs/interpret', {
    method: 'POST',
    body,
    signal,
  });
}
