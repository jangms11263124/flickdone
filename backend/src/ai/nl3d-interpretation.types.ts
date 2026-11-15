import { z } from 'zod';
import { planSchema } from '../model-jobs/model-jobs.schema';

export const NL3D_PROMPT_VERSION = 'nl3d-interpretation-r5';
export const NL3D_TIMEOUT_MS = 20000;
export const interpretationRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(500),
  sourceFileId: z.string().min(1).max(24).nullable(),
});
export const interpretationKindSchema = z.enum([
  'GENERATE',
  'SHAPE_EDIT',
  'PRECISE_EDIT',
  'NEEDS_CLARIFICATION',
  'UNSUPPORTED',
]);
export const interpretationWarningSchema = z.strictObject({
  code: z.enum([
    'DIMENSIONS_APPROXIMATE',
    'COLOR_IS_MATERIAL',
    'ORDER_OPTION',
    'OUT_OF_SCOPE',
    'CONTENT_REJECTED',
    // 원본을 고치는 중에 새로 만들기를 요청함. 서버만 낸다(Qwen 형식에는 없음). 화면이 '새로운 모델 만들기'를 붙인다(S15P31D110-369)
    'NEW_MODEL_NEEDS_RESET',
  ]),
  message: z.string().trim().min(1).max(500),
});
export const interpretationAnswerSchema = z.strictObject({
  kind: interpretationKindSchema,
  subjectKo: z.string().trim().min(1).max(100).optional(),
  summaryKo: z.string().trim().min(1).max(1000),
  plan: planSchema.nullable(),
  questionsKo: z.array(z.string().trim().min(1).max(500)).max(3),
  warnings: z.array(interpretationWarningSchema).max(20),
});
export const interpretationResponseSchema = interpretationAnswerSchema.extend({
  interpretationId: z.string().min(1).max(64),
});
export type InterpretationAnswer = z.infer<typeof interpretationAnswerSchema>;
export type InterpretationResponse = z.infer<
  typeof interpretationResponseSchema
>;
export type InterpretationInput = {
  text: string;
  source: null | {
    format: 'STL' | 'OBJ';
    unit: 'MM' | 'INCH';
    bboxMm: { x: number; y: number; z: number };
    /**
     * 말로 만든 결과(sourceJobId)를 고칠 때 원본이 무엇인지(model-jobs/source-subject.ts). 처음 생성의 subject,
     * 없으면 그 생성 문장(promptEn). 올린 파일에서 시작했거나 찾지 못하면 없다.
     * 지시문(r4)은 source metadata를 신뢰하지 않는 DATA로 다룬다
     */
    subject?: string;
  };
  /**
   * 원본 종류. 원본이 있는데 새로 만들기로 해석되면 안내 문구를 고르는 데만 쓴다.
   * Qwen에는 보내지 않는다(공급자는 text·source만 보낸다). 없으면 올린 파일로 본다
   */
  sourceOrigin?: 'UPLOAD' | 'MODEL_JOB';
};
export abstract class Nl3dInterpretationProvider {
  abstract complete(
    input: InterpretationInput,
    signal: AbortSignal,
    errors: string[],
  ): Promise<{ rawOutput: string; model: string }>;
}
export class Nl3dModelError extends Error {
  constructor(
    readonly code:
      | 'MODEL_UNAVAILABLE'
      | 'MODEL_TIMEOUT'
      | 'MODEL_INVALID_OUTPUT'
      | 'MODEL_CALL_LIMIT',
  ) {
    super(code);
  }
}
