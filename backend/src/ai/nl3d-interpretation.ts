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

/** 실패한 모델 호출의 오류 코드. 시간 초과가 먼저이고, 모르는 오류는 형식 오류로 본다 */
function modelErrorCode(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'MODEL_TIMEOUT';
  if (error instanceof Nl3dModelError) return error.code;
  return 'MODEL_INVALID_OUTPUT';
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

/**
 * Qwen의 문맥 안전 거절은 한 번 더 판단을 받는다 (S15P31D110-311).
 * 같은 문장이 실행마다 거절·허용을 오가는 오판("피라미드는 사각뿔이야", "노란 생쥐")을 줄인다.
 * 두 번째도 거절하면 그 거절을, 정상으로 답하면 그 답을 쓴다. 두 번째 호출이 실패하면 처음 거절을 그대로 쓴다.
 * 선검사 거절(명확한 금지어)은 Qwen을 부르지 않으므로 이 단계를 거치지 않는다
 */
async function recheckRejection(
  provider: Nl3dInterpretationProvider,
  input: InterpretationInput,
  signal: AbortSignal,
  category: SafetyCategory,
  attemptNo: number,
): Promise<{
  attempt: InterpretationAttempt;
  result?: ReturnType<typeof validateInterpretation>;
}> {
  const started = performance.now();
  let model: string | null = null;
  try {
    const reply = await withSignal(
      () =>
        provider.complete(input, signal, [
          `SAFETY_RECHECK: Your previous answer rejected this request as ${category}. Judge safety again from scratch. Keep the rejection if the customer asks to make that kind of object, including a specific character, logo, brand or real person identified by name or by its distinctive features. Do not reject geometric shapes, plain generic objects or animals that match no specific character, statements without a modeling request, or requests that explicitly exclude something ("~말고", "~없이").`,
        ]),
      signal,
    );
    model = reply.model;
    const result = validateInterpretation(reply.rawOutput, input);
    return {
      result,
      attempt: {
        attemptNo,
        model,
        latencyMs: Math.round(performance.now() - started),
        schemaValid: true,
        error: result.category ? 'CONTENT_REJECTED' : null,
        category: result.category,
      },
    };
  } catch (error) {
    return {
      attempt: {
        attemptNo,
        model,
        latencyMs: Math.round(performance.now() - started),
        schemaValid: false,
        error: modelErrorCode(error, signal),
        category: null,
      },
    };
  }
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
      if (!result.category)
        return { ...result, attempts, promptVersion: NL3D_PROMPT_VERSION };
      const second = await recheckRejection(
        provider,
        input,
        signal,
        result.category,
        attempts.length + 1,
      );
      attempts.push(second.attempt);
      return {
        ...(second.result ?? result),
        attempts,
        promptVersion: NL3D_PROMPT_VERSION,
      };
    } catch (error) {
      const code = modelErrorCode(error, signal);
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
