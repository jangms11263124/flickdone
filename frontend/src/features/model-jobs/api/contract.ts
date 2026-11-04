import type { ModelJobCreate, ModelJobPlan } from './model-jobs-api';

/**
 * 생성 API 타입(api-schema.ts)에 아직 없는 값. docs/ai/213-nl3d-contract.md 기준으로 따로 두고,
 * BE가 OpenAPI에 넣으면 생성 타입으로 바꾼다 (S15P31D110-177 해석 · -175 결과 등록).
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

/** 문장 해석 결과 (계약 3장, 사용자 API는 8장 제안 `POST /model-jobs/interpret`) */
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

/** BE 화면 흐름 문서(2026-11-03) ② 형식. 이름 · 형식은 S15P31D110-177에서 확정한다 */
export type ModelInterpretRequest = {
  /** 고객 문장 1~MAX_MODEL_TEXT자 */
  text: string;
  /** 올린 파일을 고칠 때 그 파일, 새로 만들면 null */
  sourceFileId: string | null;
  /**
   * BE 요청(제안): 다 만든 내 작업의 결과를 고칠 때 그 작업 (말로 고치기, S15P31D110-234).
   * 결과는 accept 전에는 파일이 아니라 sourceFileId로 넘길 수 없다. 원본 크기는 그 작업의 result.mesh.bboxMm을 쓴다
   */
  sourceJobId?: string | null;
};

/** 작업 접수 본문. 말로 고치기는 원본으로 다 만든 작업(sourceJobId, BE 요청 제안)을 넘긴다 */
export type ModelJobCreateBody = ModelJobCreate & { sourceJobId?: string };

/** 결과 등록 (계약 8장 제안 `POST /model-jobs/{jobId}/accept`, S15P31D110-175). 두 번 불러도 같은 fileId */
export type ModelJobAccepted = { fileId: string };

/**
 * 미리보기 서명 URL (계약 8장 제안 `GET /model-jobs/{jobId}/preview-url`, S15P31D110-175). 형식은 FE 제안이다.
 * 몇 분 동안만 열려 expiresAt 전에 다시 받는다. 정밀 편집은 GPU 단계가 없어 색 있는 모양 · 그림이 null이다
 */
export type ModelJobPreviewUrls = {
  /** 출력될 모습(회색) preview.glb. 두께 보강 · 고리가 들어간 모양 */
  previewGlbUrl: string;
  /** AI가 이해한 모습(색) baked.glb. 텍스처 색은 출력물 색이 아니라 화면은 쓰지 않는다(색은 재질에서 고름, 2026-11-04 민석) */
  bakedGlbUrl: string | null;
  /** AI가 먼저 그린 그림 concept.png */
  conceptImageUrl: string | null;
  expiresAt: string;
};

/**
 * BE 요청(제안): 작업 조회 응답에 더해 주었으면 하는 값. 대기 앞 건수(queueAhead) · 시작 시각(startedAt)은
 * S15P31D110-244로 생성 타입에 들어왔다
 */
export type ModelJobProposedFields = {
  /** 말로 고치기의 원본 작업 (접수 본문 sourceJobId를 그대로 돌려준다) */
  sourceJobId?: string | null;
};
