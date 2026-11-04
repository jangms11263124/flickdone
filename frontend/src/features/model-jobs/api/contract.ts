import type { ModelJobPlan } from './model-jobs-api';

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
};

/**
 * BE 요청(제안): 작업 조회 응답에 더해 주었으면 하는 값. model_jobs에 없다.
 * - queueAhead: WAITING_GPU일 때 내 앞의 GPU 대기 건수. 화면은 건당 2~3분으로 예상 시간을 계산한다(계약 9장)
 * - startedAt: GPU(정밀 편집이면 CPU)가 처음 점유한 시각. 없으면 접수 시각(createdAt)부터 잰다
 */
export type ModelJobProposedFields = {
  queueAhead?: number | null;
  startedAt?: string | null;
};
