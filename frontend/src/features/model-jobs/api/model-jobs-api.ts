import { apiRequest, watchEventStream, type EventStreamWatch } from '@/lib/api';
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

/** 작업 변경 신호를 열어 두고 끊기면 다시 연다(watchEventStream). 돌려준 함수로 닫는다 */
export function watchModelJobEvents(
  jobId: string,
  {
    onEvent,
    ...handlers
  }: Omit<EventStreamWatch, 'onMessage'> & {
    onEvent: (event: ModelJobEvent) => void;
  },
) {
  return watchEventStream(`/model-jobs/${encodeURIComponent(jobId)}/events`, {
    ...handlers,
    onMessage: (data) => {
      const event = parseEvent(data);
      if (event) onEvent(event);
    },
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
 * 다 만든 결과(result.stl)를 내 MODEL 파일로 등록한다 (S15P31D110-175). 받은 fileId를 견적 품목으로 넣는다 ('이 모양으로 진행').
 * fileName(선택, S15P31D110-289): 파일 칩 · 견적서에 보일 이름(예: 해석의 subjectKo "아기 고양이 피규어"). 서버가 .stl을 붙인다.
 * 주지 않으면 서버가 원본 이름_수정 · 생성 대상 이름 · 작업 번호 순으로 정한다. 이미 등록한 결과는 이름을 바꾸지 않는다
 */
export function acceptModelJob(jobId: string, fileName?: string) {
  return apiRequest<ModelJobAccepted>(
    `/model-jobs/${encodeURIComponent(jobId)}/accept`,
    fileName ? { method: 'POST', body: { fileName } } : { method: 'POST' },
  );
}

/**
 * 견적 품목의 파일을 다 만든 결과 파일로 바꾼다 (BE 요청 제안, S15P31D110-235 '견적에 수정 N 쓰기').
 * 품목 번호 · 조건은 그대로 두고 다시 분석 · 계산한다. 아직 BE에 없어 화면은 '견적에 수정 N 쓰기 · 준비 중'으로 두고 부르지 않는다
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
 * 문장 해석 `POST /model-jobs/interpret` (S15P31D110-177, 요청 `{ text, sourceFileId }`).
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
