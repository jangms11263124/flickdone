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
  };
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
