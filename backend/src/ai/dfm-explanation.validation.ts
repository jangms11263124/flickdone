import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  allowedAdvice,
  reasonCode,
  type AdviceCode,
} from './dfm-explanation.catalog';
import {
  DfmExplanationError,
  EXPLANATION_VERSION,
  type ExplanationInput,
  type ExplanationRequest,
} from './dfm-explanation.types';

const answerSchema = z
  .object({
    requestId: z.uuid(),
    snapshotHash: z.string().length(64),
    checks: z
      .array(
        z
          .object({
            ruleCode: z.string().max(64),
            verdict: z.string().max(8),
            measured: z.string().max(400).nullable(),
            threshold: z.string().max(400).nullable(),
            unit: z.string().max(16).nullable(),
            reasonCode: z.string().max(128),
            adviceCodes: z.array(z.string().max(64)).min(1).max(2),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();

export function explanationSnapshotHash(input: ExplanationInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        promptVersion: EXPLANATION_VERSION,
        context: {
          quoteRevisionId: input.context.quoteRevisionId,
          quoteRevisionItemId: input.context.quoteRevisionItemId,
          meshAnalysisId: input.context.meshAnalysisId,
          materialCode: input.context.materialCode,
          policyVersion: input.context.policyVersion,
        },
        checks: input.checks
          .map((fact) => ({
            ruleCode: fact.ruleCode,
            verdict: fact.verdict,
            measured: fact.measured,
            threshold: fact.threshold,
            unit: fact.unit,
          }))
          .sort((a, b) => a.ruleCode.localeCompare(b.ruleCode, 'en')),
      }),
    )
    .digest('hex');
}

export function validateExplanationAnswer(
  rawOutput: string,
  request: ExplanationRequest,
): Map<string, AdviceCode[]> {
  try {
    if (rawOutput.length > 32000) throw new Error('oversized answer');
    const parsed = answerSchema.parse(JSON.parse(rawOutput) as unknown);
    if (
      parsed.requestId !== request.requestId ||
      parsed.snapshotHash !== request.snapshotHash ||
      parsed.checks.length !== request.checks.length
    )
      throw new Error('wrong response scope');
    const choices = new Map<string, AdviceCode[]>();
    for (const row of parsed.checks) {
      const expected = request.checks.find(
        (check) => check.ruleCode === row.ruleCode,
      );
      if (
        !expected ||
        choices.has(row.ruleCode) ||
        row.verdict !== expected.verdict ||
        row.measured !== expected.measured ||
        row.threshold !== expected.threshold ||
        row.unit !== expected.unit ||
        row.reasonCode !== reasonCode(expected)
      )
        throw new Error('facts changed');
      const approved = allowedAdvice(expected);
      if (
        new Set(row.adviceCodes).size !== row.adviceCodes.length ||
        row.adviceCodes.some((code) => !approved.includes(code as AdviceCode))
      )
        throw new Error('unsupported advice');
      choices.set(row.ruleCode, row.adviceCodes as AdviceCode[]);
    }
    return choices;
  } catch {
    throw new DfmExplanationError('MODEL_INVALID_OUTPUT');
  }
}

export function explanationResponseJsonSchema(
  request: ExplanationRequest,
): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['requestId', 'snapshotHash', 'checks'],
    properties: {
      requestId: { type: 'string', const: request.requestId },
      snapshotHash: { type: 'string', const: request.snapshotHash },
      checks: {
        type: 'array',
        minItems: request.checks.length,
        maxItems: request.checks.length,
        items: {
          anyOf: request.checks.map((fact) => ({
            type: 'object',
            additionalProperties: false,
            required: [
              'ruleCode',
              'verdict',
              'measured',
              'threshold',
              'unit',
              'reasonCode',
              'adviceCodes',
            ],
            properties: {
              ruleCode: { type: 'string', const: fact.ruleCode },
              verdict: { type: 'string', const: fact.verdict },
              measured: {
                type: fact.measured === null ? 'null' : 'string',
                const: fact.measured,
              },
              threshold: {
                type: fact.threshold === null ? 'null' : 'string',
                const: fact.threshold,
              },
              unit: {
                type: fact.unit === null ? 'null' : 'string',
                const: fact.unit,
              },
              reasonCode: { type: 'string', const: reasonCode(fact) },
              adviceCodes: {
                type: 'array',
                minItems: 1,
                maxItems: 2,
                // Qwen 서버(xgrammar)는 uniqueItems를 지원하지 않아 요청 전체를 400으로 거절한다 (242).
                // 중복 권고는 validateExplanationAnswer의 Set 검사로 계속 거절한다
                items: { type: 'string', enum: allowedAdvice(fact) },
              },
            },
          })),
        },
      },
    },
  };
}
