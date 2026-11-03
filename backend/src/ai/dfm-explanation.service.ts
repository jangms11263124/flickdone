import { randomUUID } from 'node:crypto';
import { renderExplanation } from './dfm-explanation.catalog';
import {
  DfmExplanationError,
  EXPLANATION_VERSION,
  explanationInputSchema,
  type DfmExplanationProvider,
  type ExplanationBatch,
  type ExplanationInput,
  type ExplanationRequest,
} from './dfm-explanation.types';
import {
  explanationSnapshotHash,
  validateExplanationAnswer,
} from './dfm-explanation.validation';

function initialBatch(input: ExplanationInput): ExplanationBatch {
  return {
    requestId: randomUUID(),
    snapshotHash: explanationSnapshotHash(input),
    context: structuredClone(input.context),
    promptVersion: EXPLANATION_VERSION,
    outcome: input.checks.some((row) => row.verdict !== 'PASS')
      ? 'PENDING'
      : 'SKIPPED',
    failureCode: null,
    checks: input.checks.map((row) => ({
      ...row,
      explanation: row.defaultExplanation,
      explanationSource: 'DEFAULT',
      explanationModel: null,
      explanationPromptVersion: null,
    })),
  };
}

/** Standalone AI core; the BE caller owns persistence and stale-write transactions. */
export class DfmExplanationService {
  constructor(
    private readonly provider: DfmExplanationProvider,
    private readonly timeoutMs = 5000,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 25000)
      throw new Error('INVALID_EXPLANATION_TIMEOUT');
  }

  start(untrusted: unknown): {
    initial: ExplanationBatch;
    completion: Promise<ExplanationBatch>;
  } {
    const input = explanationInputSchema.parse(untrusted);
    const batch = initialBatch(input);
    return {
      initial: structuredClone(batch),
      completion:
        batch.outcome === 'SKIPPED'
          ? Promise.resolve(structuredClone(batch))
          : this.complete(batch),
    };
  }

  private async complete(batch: ExplanationBatch): Promise<ExplanationBatch> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request: ExplanationRequest = {
      requestId: batch.requestId,
      snapshotHash: batch.snapshotHash,
      checks: batch.checks.filter((row) => row.verdict !== 'PASS'),
    };
    try {
      const response = await Promise.race([
        Promise.resolve().then(() =>
          this.provider.complete(structuredClone(request), controller.signal),
        ),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new DfmExplanationError('MODEL_TIMEOUT'));
          }, this.timeoutMs);
        }),
      ]);
      if (response.model.length < 1 || response.model.length > 100)
        throw new DfmExplanationError('MODEL_INVALID_OUTPUT');
      const choices = validateExplanationAnswer(response.rawOutput, request);
      return {
        ...batch,
        outcome: 'AI',
        checks: batch.checks.map((fact) => {
          const selected = choices.get(fact.ruleCode);
          if (!selected) return { ...fact };
          return {
            ...fact,
            explanation: renderExplanation(fact, selected),
            explanationSource: 'AI',
            explanationModel: response.model,
            explanationPromptVersion: EXPLANATION_VERSION,
          };
        }),
      };
    } catch (error) {
      return {
        ...batch,
        outcome: 'FALLBACK',
        failureCode:
          error instanceof DfmExplanationError ? error.code : 'MODEL_ERROR',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A BE transaction must compare these identities again at the actual UPDATE. */
export function canApplyDfmExplanation(
  result: ExplanationBatch,
  currentInput: unknown,
  currentRequestId: string,
): boolean {
  const parsed = explanationInputSchema.safeParse(currentInput);
  return (
    parsed.success &&
    result.requestId === currentRequestId &&
    result.promptVersion === EXPLANATION_VERSION &&
    result.snapshotHash ===
      explanationSnapshotHash({
        context: result.context,
        checks: result.checks,
      }) &&
    result.snapshotHash === explanationSnapshotHash(parsed.data) &&
    result.context.quoteRevisionId === parsed.data.context.quoteRevisionId &&
    result.context.quoteRevisionItemId ===
      parsed.data.context.quoteRevisionItemId &&
    result.context.meshAnalysisId === parsed.data.context.meshAnalysisId &&
    result.outcome === 'AI'
  );
}
