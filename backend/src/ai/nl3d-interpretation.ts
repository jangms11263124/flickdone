import { z } from 'zod';
import {
  NL3D_PROMPT_VERSION,
  Nl3dInterpretationProvider,
  Nl3dModelError,
  type InterpretationInput,
  type InterpretationAnswer,
} from './nl3d-interpretation.types';
import { rejectedCategory, type SafetyCategory } from './nl3d-safety';
import {
  rejectedAnswer,
  validateInterpretation,
} from './nl3d-interpretation.validation';

export type InterpretationAttempt = {
  attemptNo: number;
  model: string | null;
  latencyMs: number;
  schemaValid: boolean;
  error: string | null;
  category: SafetyCategory | null;
};
export class InterpretationFailure extends Error {
  constructor(readonly attempts: InterpretationAttempt[]) {
    super('AI_UNAVAILABLE');
  }
}

async function withSignal<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new Nl3dModelError('MODEL_TIMEOUT'));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

/**
 * 다시 물을 때 무엇이 틀렸는지 알려 준다. 막연한 재질문은 같은 답을 되풀이한다
 * (2026-11-04 실제 평가: 짧은 생성 요청의 promptEn이 두 번 모두 4단어 미만)
 */
function retryFeedback(error: unknown): string[] {
  const issues =
    error instanceof z.ZodError
      ? error.issues
          .slice(0, 5)
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      : [];
  return [
    'MODEL_INVALID_OUTPUT: 응답 형식·계획 범위·종류와 원본 관계를 다시 확인해 주세요.',
    ...issues,
  ];
}

/** DB 없는 공통 실행부. 실제 평가도 HTTP API와 동일한 선검사·재질문·검증을 사용한다. */
export async function interpretNl3d(
  provider: Nl3dInterpretationProvider,
  input: InterpretationInput,
  signal: AbortSignal,
): Promise<{
  answer: InterpretationAnswer;
  attempts: InterpretationAttempt[];
  promptVersion: string;
}> {
  const category = rejectedCategory(input.text);
  if (category)
    return {
      answer: rejectedAnswer(category),
      attempts: [
        {
          attemptNo: 0,
          model: null,
          latencyMs: 0,
          schemaValid: true,
          error: 'CONTENT_REJECTED',
          category,
        },
      ],
      promptVersion: NL3D_PROMPT_VERSION,
    };
  const attempts: InterpretationAttempt[] = [];
  let feedback: string[] = [];
  for (let attemptNo = 1; attemptNo <= 2; attemptNo++) {
    const started = performance.now();
    let model: string | null = null;
    try {
      const reply = await withSignal(
        () => provider.complete(input, signal, feedback),
        signal,
      );
      model = reply.model;
      const result = validateInterpretation(reply.rawOutput, input);
      attempts.push({
        attemptNo,
        model,
        latencyMs: Math.round(performance.now() - started),
        schemaValid: true,
        error: result.category ? 'CONTENT_REJECTED' : null,
        category: result.category,
      });
      return { ...result, attempts, promptVersion: NL3D_PROMPT_VERSION };
    } catch (error) {
      const code = signal.aborted
        ? 'MODEL_TIMEOUT'
        : error instanceof Nl3dModelError
          ? error.code
          : 'MODEL_INVALID_OUTPUT';
      attempts.push({
        attemptNo,
        model,
        latencyMs: Math.round(performance.now() - started),
        schemaValid: false,
        error: code,
        category: null,
      });
      if (code !== 'MODEL_INVALID_OUTPUT' || signal.aborted) break;
      feedback = retryFeedback(error);
    }
  }
  throw new InterpretationFailure(attempts);
}
