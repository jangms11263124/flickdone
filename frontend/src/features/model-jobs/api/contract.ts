import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';
import type { ModelJobCreate, ModelJobPlan } from './model-jobs-api';

/**
 * 생성 API 타입(api-schema.ts)으로 다 나타내지 못하는 값. docs/ai/213-nl3d-contract.md 기준으로 따로 둔다.
 * - 해석(S15P31D110-177)은 BE에 있다. 응답은 생성 타입보다 넓은 아래 형식으로 받는다(생성 응답을 그대로 넣을 수 있음)
 * - 결과 등록 · 미리보기 주소(-175)와 sourceJobId(계약 8.2, -178)는 BE에 들어왔다. 결과 등록 · 미리보기는 생성 타입을 쓰고,
 *   나머지 제안 타입은 생성 타입과 같은지 contract.test-d.ts로 묶어 두었다
 * - 품목 파일 바꾸기(-235)는 제안이라 BE가 OpenAPI에 넣으면 생성 타입으로 바꾼다
 */

/** 진행 단계 (계약 4.2). 생성 타입은 string이라 화면 문구용으로 좁힌다 */
export const MODEL_JOB_STAGES = [
  'DOWNLOADING_SOURCE',
  'RENDERING_SOURCE',
  'GENERATING_IMAGE',
  'EDITING_IMAGE',
  'REMOVING_BACKGROUND',
  'BUILDING_3D',
  'EDITING_3D',
  'BAKING',
  'MAKING_PRINTABLE',
  'APPLYING_OPERATIONS',
  'CHECKING_DFM',
  'UPLOADING_RESULT',
] as const;
export type ModelJobStage = (typeof MODEL_JOB_STAGES)[number];

export type InterpretationKind =
  | 'GENERATE'
  | 'SHAPE_EDIT'
  | 'PRECISE_EDIT'
  | 'NEEDS_CLARIFICATION'
  | 'UNSUPPORTED';

export type ContractWarning = { code: string; message: string };

/** 문장 해석 결과 (계약 3장, `POST /model-jobs/interpret` 응답) */
export type ModelInterpretation = {
  interpretationId: string;
  kind: InterpretationKind;
  summaryKo: string;
  /** NEEDS_CLARIFICATION · UNSUPPORTED면 null */
  plan: ModelJobPlan | null;
  questionsKo: string[];
  warnings: ContractWarning[];
  /**
   * BE 요청(제안): 만들 대상의 한국어 이름("아기 고양이 피규어"). 고객이 크기를 고치면 summaryKo의 숫자가 맞지 않아
   * 화면이 "아기 고양이 피규어 · 가장 긴 변 60mm"처럼 다시 쓴다. 없으면 대상 이름 없이 쓴다
   */
  subjectKo?: string;
};

/** 해석에 보내는 글 길이 상한 (BE 화면 흐름 문서 ② "고객 문장 1~500자") */
export const MAX_MODEL_TEXT = 500;

/**
 * 해석 요청. 문장(1~MAX_MODEL_TEXT자)과 고칠 올린 파일(새로 만들면 null)은 생성 타입 그대로다
 */
export type ModelInterpretRequest = ApiRequestBody<
  '/model-jobs/interpret',
  'post'
> & {
  /**
   * 다 만든 내 작업의 결과를 고칠 때 그 작업 (말로 고치기 S15P31D110-234, BE는 -178). 이때 sourceFileId는 null이다.
   * 결과는 accept 전에는 파일이 아니라 sourceFileId로 넘길 수 없다. 원본 크기는 그 작업의 result.mesh.bboxMm을 쓴다
   */
  sourceJobId?: string | null;
};

/** 작업 접수 본문. 말로 고치기는 원본으로 다 만든 작업(sourceJobId, 계약 8.2)을 넘긴다. 생성 타입에 들어왔다(-178) */
export type ModelJobCreateBody = ModelJobCreate;

/** 결과 등록 `POST /model-jobs/{jobId}/accept` (S15P31D110-175, docs/api.md 14장). 두 번 불러도 같은 fileId */
export type ModelJobAccepted = ApiResponse<
  '/model-jobs/{jobId}/accept',
  'post'
>;

/**
 * 품목 파일 바꾸기 본문 (BE 요청 제안 `PUT /quotes/{quoteNo}/items/{itemNo}/file`, S15P31D110-235 '견적에 수정 N 쓰기').
 * 품목 번호 · 재질 · 수량 · 후공정은 그대로 두고 파일만 바꾼 뒤 다시 분석 · 계산한다. 응답은 품목 옵션 수정과 같은 접수용 견적 전체.
 * 지금은 품목 추가 · 옵션 수정 · 빼기만 있어 화면은 '준비 중'으로 둔다
 */
export type QuoteItemFileReplace = { fileId: string };

/**
 * 미리보기 서명 URL `GET /model-jobs/{jobId}/preview-url` (S15P31D110-175, docs/api.md 14장). 5분만 열려 expiresAt 전에 다시 받는다.
 * - previewGlbUrl: 출력될 모습(회색) preview.glb. 두께 보강 · 고리가 들어간 모양. 화면은 이것만 쓴다
 * - bakedGlbUrl: AI가 이해한 모습(색) baked.glb. 텍스처 색은 출력물 색이 아니라 쓰지 않는다(색은 재질 · 도색에서 고름, 2026-11-04 민석, -299)
 * - conceptImageUrl: AI가 먼저 그린 그림 concept.png
 * 정밀 편집은 GPU 단계가 없어 bakedGlbUrl · conceptImageUrl이 null이다
 */
export type ModelJobPreviewUrls = ApiResponse<
  '/model-jobs/{jobId}/preview-url',
  'get'
>;

/**
 * BE 요청(제안)으로 작업 조회 응답에 더한 값. 대기 앞 건수(queueAhead) · 시작 시각(startedAt)은 S15P31D110-244,
 * sourceJobId는 -178로 생성 타입에 들어왔다
 */
export type ModelJobProposedFields = {
  /** 말로 고치기의 원본 작업 (접수 본문 sourceJobId를 그대로 돌려준다) */
  sourceJobId?: string | null;
};
