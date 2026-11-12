import { z } from 'zod';
import Decimal from 'decimal.js';
import { dfmRuleCode, dfmVerdict } from '../db/schema/enums';
import type { DfmCheck } from '../dfm/dfm-rules';

// r2(2026-11-12, S15P31D110-387): 원인 문장을 고객 말로 바꿈(모델 입력 reason도 바뀜). 프롬프트 본문은 r1과 같다
export const EXPLANATION_VERSION = 'dfm-explanation-r2';
export const decimalText = z
  .string()
  .min(1)
  .max(400)
  .refine((value) => {
    if (value.length > 400) return false;
    if (![...value].every((c) => '0123456789.eE+-'.includes(c))) return false;
    try {
      const number = new Decimal(value);
      return number.isFinite() && number.gte(0);
    } catch {
      return false;
    }
  }, '유한한 음이 아닌 소수 문자열이 필요합니다');
const factFields = z
  .object({
    ruleCode: z.enum(dfmRuleCode.enumValues),
    verdict: z.enum(dfmVerdict.enumValues),
    measured: decimalText.nullable(),
    threshold: decimalText.nullable(),
    unit: z.enum(['MM', 'RATIO', 'BOOLEAN']).nullable(),
    defaultExplanation: z
      .string()
      .min(1)
      .max(3000)
      .refine((value) => value.trim().length > 0),
  })
  .strict();
type FactFields = z.infer<typeof factFields>;

function issue(context: z.RefinementCtx, message: string): void {
  context.addIssue({ code: 'custom', message });
}
function validateUnits(fact: FactFields, context: z.RefinementCtx): void {
  const expected = {
    MIN_WALL: 'MM',
    MIN_FEATURE: 'MM',
    OVERHANG: 'RATIO',
    ENCLOSED_CAVITY: 'BOOLEAN',
    BUILD_VOLUME: null,
    MESH_ERROR: null,
  } as const;
  if (fact.unit !== expected[fact.ruleCode])
    issue(context, '규칙과 단위가 일치하지 않습니다');
  if (fact.measured !== null && fact.unit === null)
    issue(context, '수치에는 단위가 필요합니다');
}
function validateRanges(fact: FactFields, context: z.RefinementCtx): void {
  for (const value of [fact.measured, fact.threshold]) {
    if (value === null) continue;
    const number = new Decimal(value);
    if (fact.unit === 'RATIO' && number.gt(1))
      issue(context, '비율은 0~1입니다');
    if (fact.unit === 'BOOLEAN' && !number.eq(0) && !number.eq(1))
      issue(context, 'Boolean 수치는 0 또는 1입니다');
  }
  if (
    fact.unit === 'BOOLEAN' &&
    fact.threshold !== null &&
    !new Decimal(fact.threshold).eq(0)
  )
    issue(context, '공동 기준값은 0입니다');
}
function numericPass(
  fact: FactFields,
  measured: Decimal,
  threshold: Decimal,
): boolean {
  if (fact.ruleCode === 'OVERHANG') return measured.lte(threshold);
  if (fact.ruleCode === 'ENCLOSED_CAVITY') return measured.eq(0);
  return measured.gte(threshold);
}
function validateComparison(fact: FactFields, context: z.RefinementCtx): void {
  if (
    !['MIN_WALL', 'MIN_FEATURE', 'OVERHANG', 'ENCLOSED_CAVITY'].includes(
      fact.ruleCode,
    )
  )
    return;
  // Only MIN_FEATURE may end without a value: approved absence PASS or unmeasured NOT_RUN WARN (S15P31D110-243)
  const featureWithoutValue =
    fact.ruleCode === 'MIN_FEATURE' &&
    fact.verdict !== 'FAIL' &&
    fact.measured === null;
  if (
    fact.threshold === null ||
    (fact.measured === null && !featureWithoutValue)
  )
    issue(context, '확정된 수치 판정의 값이 필요합니다');
  if (fact.measured === null || fact.threshold === null) return;
  const pass = numericPass(
    fact,
    new Decimal(fact.measured),
    new Decimal(fact.threshold),
  );
  if (pass !== (fact.verdict === 'PASS'))
    issue(context, '확정 판정과 수치가 모순됩니다');
}
export const explanationFactSchema = factFields.superRefine((fact, context) => {
  if (
    [fact.measured, fact.threshold].some(
      (value) => value !== null && !decimalText.safeParse(value).success,
    )
  )
    return;
  validateUnits(fact, context);
  validateRanges(fact, context);
  validateComparison(fact, context);
});
export const explanationInputSchema = z
  .object({
    context: z
      .object({
        quoteRevisionId: z.uuid(),
        quoteRevisionItemId: z.uuid(),
        meshAnalysisId: z.uuid(),
        policyVersion: z.string().min(1).max(100),
        materialCode: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[A-Z][A-Z0-9_]*$/),
      })
      .strict(),
    checks: z
      .array(explanationFactSchema)
      .min(1)
      .max(6)
      .refine(
        (checks) =>
          new Set(checks.map((check) => check.ruleCode)).size === checks.length,
        '규칙은 중복될 수 없습니다',
      ),
  })
  .strict();
export type ExplanationInput = z.infer<typeof explanationInputSchema>;
export type ExplanationFact = ExplanationInput['checks'][number];
export type ExplanationContext = ExplanationInput['context'];

export type ExplanationFailure =
  | 'MODEL_TIMEOUT'
  | 'MODEL_ERROR'
  | 'MODEL_INVALID_OUTPUT'
  | 'MODEL_DISABLED'
  | 'MODEL_NOT_CONFIGURED'
  | 'MODEL_CALL_LIMIT'
  | 'MODEL_BUSY';
export class DfmExplanationError extends Error {
  constructor(readonly code: ExplanationFailure) {
    super(code);
  }
}
export type ExplanationRow = ExplanationFact & {
  explanation: string;
  explanationSource: 'DEFAULT' | 'AI';
  explanationModel: string | null;
  explanationPromptVersion: string | null;
};
export type ExplanationBatch = {
  requestId: string;
  snapshotHash: string;
  context: ExplanationContext;
  promptVersion: typeof EXPLANATION_VERSION;
  outcome: 'PENDING' | 'AI' | 'FALLBACK' | 'SKIPPED';
  failureCode: ExplanationFailure | null;
  checks: ExplanationRow[];
};
export type ExplanationRequest = {
  requestId: string;
  snapshotHash: string;
  checks: ExplanationFact[];
};
export interface DfmExplanationProvider {
  complete(
    request: ExplanationRequest,
    signal: AbortSignal,
  ): Promise<{ rawOutput: string; model: string; latencyMs: number }>;
}

/** Preserve raw numeric text when supplied by the authoritative DFM evaluator. */
export function explanationFactsFromChecks(
  checks: DfmCheck[],
): ExplanationFact[] {
  return checks.map((check) => {
    if (check.measured !== null && !Number.isFinite(check.measured))
      throw new Error('DFM_NON_FINITE_MEASUREMENT');
    if (check.rawMeasured !== null && check.measured === null)
      throw new Error('DFM_RAW_MEASUREMENT_MISMATCH');
    if (
      check.rawMeasured !== null &&
      check.measured !== null &&
      new Decimal(check.rawMeasured).toNumber() !== check.measured
    ) {
      throw new Error('DFM_RAW_MEASUREMENT_MISMATCH');
    }
    return explanationFactSchema.parse({
      ruleCode: check.ruleCode,
      verdict: check.verdict,
      measured:
        check.rawMeasured ??
        (check.measured === null ? null : String(check.measured)),
      threshold: check.threshold === null ? null : String(check.threshold),
      unit: check.unit,
      defaultExplanation: check.explanation,
    });
  });
}
