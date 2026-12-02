import { Injectable } from '@nestjs/common';
import {
  extractionSchema,
  IntakeProvider,
  emptyProposal,
  type Attempt,
  type IntakeInput,
} from './intake.types';
import { toProposal } from './intake-diagnostics';
import { validateExtraction } from './intake-validation';
import { attachSpecPages } from './spec-document';

/**
 * 모델이 답을 내지 못한 호출 실패. 같은 입력을 같은 제한으로 다시 보내도 결과가 같으므로
 * 두 번째 시도 없이 이 회차를 수동 입력으로 끝낸다 (QA-001: 25초 시간 초과를 두 번 기다림)
 */
const NO_RETRY_ERRORS = new Set([
  'MODEL_TIMEOUT',
  'MODEL_QUEUE_TIMEOUT',
  'MODEL_CALL_LIMIT',
  'MODEL_NOT_CONFIGURED',
  'MODEL_DISABLED',
]);
/** 기록에 남겨도 되는 우리 쪽 오류 코드. 외부 예외 message는 URL·키를 담을 수 있어 남기지 않는다 */
const RECORDED_ERRORS = new Set([...NO_RETRY_ERRORS, 'MODEL_HTTP_FAILED']);

/**
 * 실패한 시도의 기록 문구(error), 다음 시도에 넘길 오류(nextErrors), 그만둘지(stop).
 * errors는 이 시도에 넘긴 오류 목록이다
 */
function failedAttempt(error: unknown, errors: string[]) {
  // 외부 예외의 message·응답 본문은 URL·키를 포함할 수 있어 저장하지 않는다.
  const code =
    error instanceof Error && RECORDED_ERRORS.has(error.message)
      ? error.message
      : null;
  let recorded = errors;
  if (!code)
    recorded = recorded.length ? recorded : ['MODEL_OUTPUT_OR_CALL_FAILED'];
  return {
    error: (code ?? recorded.join(',')).slice(0, 255),
    // 우리 쪽 오류 코드는 모델 출력이 없으니 고칠 것도 없다. 다시 부를 때 처음처럼 보낸다 (!375 리뷰 P5)
    nextErrors: code ? [] : recorded,
    stop: code !== null && NO_RETRY_ERRORS.has(code),
  };
}

@Injectable()
export class AiIntakeService {
  constructor(private readonly provider: IntakeProvider) {}

  /**
   * HTTP·DB에 의존하지 않는 팀 12.2 해석 어댑터. 재시도는 같은 회차의 두 번째 시도이며,
   * 모델 출력이 틀렸거나 알 수 없는 실패일 때만 한다.
   */
  async parseOrderRequest(input: IntakeInput) {
    const attempts: Attempt[] = [];
    let errors: string[] = [];
    for (let attemptNo = 1; attemptNo <= 2; attemptNo++) {
      const started = performance.now();
      let rawOutput = '';
      let model = 'unavailable';
      let latencyMs = 0;
      try {
        const result = await this.provider.complete(input, errors);
        ({ rawOutput, model, latencyMs } = result);
        const raw = extractionSchema.parse(JSON.parse(rawOutput) as unknown);
        errors = validateExtraction(raw, input);
        if (errors.length) throw new Error('MODEL_SEMANTIC_INVALID');
        attempts.push({
          attemptNo,
          rawOutput,
          model,
          latencyMs,
          schemaValid: true,
          error: null,
        });
        return {
          ...attachSpecPages(
            toProposal(raw, input),
            [input.text, ...input.history.map((h) => h.answer)].join('\n'),
            input.specPages,
          ),
          rawOutput,
          attempts,
          manualInputRequired: false,
        };
      } catch (error) {
        const failure = failedAttempt(error, errors);
        attempts.push({
          attemptNo,
          rawOutput,
          model,
          latencyMs: latencyMs || Math.round(performance.now() - started),
          schemaValid: false,
          error: failure.error,
        });
        errors = failure.nextErrors;
        if (failure.stop) break;
      }
    }
    return {
      ...emptyProposal(input),
      rawOutput: attempts.at(-1)?.rawOutput ?? '',
      attempts,
      manualInputRequired: true,
    };
  }
}
