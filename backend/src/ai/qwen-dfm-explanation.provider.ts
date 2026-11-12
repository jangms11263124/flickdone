import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  allowedAdvice,
  reasonCode,
  reasonText,
} from './dfm-explanation.catalog';
import {
  DfmExplanationError,
  type DfmExplanationProvider,
  type ExplanationRequest,
} from './dfm-explanation.types';
import { explanationResponseJsonSchema } from './dfm-explanation.validation';

export type DfmModelConfig = {
  enabled: boolean;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  maxCalls: number;
  timeoutMs: number;
};
const responseSchema = z.object({
  model: z.string().min(1).max(100).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().max(32000) }),
      }),
    )
    .length(1),
});
const promptFile = [
  join(__dirname, 'assets/dfm-explanation-r2.md'),
  // The current Nest build emits JS under dist/src while assets go to dist/ai.
  join(__dirname, '../../ai/assets/dfm-explanation-r2.md'),
].find((candidate) => existsSync(candidate));
if (!promptFile) throw new Error('EXPLANATION_PROMPT_NOT_FOUND');
const prompt = readFileSync(promptFile, 'utf8');

/**
 * 같은 Qwen 서버를 쓰는 다른 호출(주문 해석의 `ModelQueue`)과 동시 실행 수를 함께 지키려면 그 대기열을 넘긴다.
 * 대기 시간이 지나면 `MODEL_QUEUE_TIMEOUT`으로 거절해야 한다(그때 설명은 기본 문구 유지)
 */
export type ModelRunQueue = {
  run<T>(work: () => Promise<T>): Promise<T>;
};

/** Opt-in adapter, not registered in NestJS until BE scheduling/persistence is agreed. */
export class QwenDfmExplanationProvider implements DfmExplanationProvider {
  private calls = 0;
  private active = 0;
  get attemptedModelCalls(): number {
    return this.calls;
  }
  constructor(
    private readonly config: DfmModelConfig,
    private readonly queue?: ModelRunQueue,
  ) {
    if (
      !Number.isSafeInteger(config.maxCalls) ||
      config.maxCalls < 1 ||
      !Number.isSafeInteger(config.timeoutMs) ||
      config.timeoutMs < 1 ||
      config.timeoutMs > 25000 ||
      config.model.length < 1 ||
      config.model.length > 100
    )
      throw new Error('INVALID_EXPLANATION_MODEL_CONFIG');
  }
  async complete(request: ExplanationRequest, signal: AbortSignal) {
    if (!this.config.enabled) throw new DfmExplanationError('MODEL_DISABLED');
    if (!this.config.baseUrl || !this.config.apiKey)
      throw new DfmExplanationError('MODEL_NOT_CONFIGURED');
    if (signal.aborted) throw new DfmExplanationError('MODEL_TIMEOUT');
    // 공용 대기열이 없을 때만 이 인스턴스 혼자 동시 2개로 막는다
    if (!this.queue && this.active >= 2)
      throw new DfmExplanationError('MODEL_BUSY');
    if (this.calls >= this.config.maxCalls)
      throw new DfmExplanationError('MODEL_CALL_LIMIT');
    const target = new URL(
      this.config.baseUrl.replace(/\/$/, '') + '/chat/completions',
    );
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    )
      throw new DfmExplanationError('MODEL_NOT_CONFIGURED');
    this.calls++;
    if (!this.queue) return this.send(request, signal, target);
    try {
      return await this.queue.run(() => {
        if (signal.aborted) throw new DfmExplanationError('MODEL_TIMEOUT');
        return this.send(request, signal, target);
      });
    } catch (error) {
      if (error instanceof DfmExplanationError) throw error;
      if (error instanceof Error && error.message === 'MODEL_QUEUE_TIMEOUT')
        throw new DfmExplanationError('MODEL_BUSY');
      throw new DfmExplanationError('MODEL_ERROR');
    }
  }

  private async send(
    request: ExplanationRequest,
    signal: AbortSignal,
    target: URL,
  ) {
    this.active++;
    const started = performance.now();
    try {
      const response = await fetch(target, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(this.config.timeoutMs),
        ]),
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0,
          max_tokens: 2500,
          chat_template_kwargs: { enable_thinking: false },
          messages: [
            { role: 'system', content: prompt },
            {
              role: 'user',
              content: JSON.stringify({
                requestId: request.requestId,
                snapshotHash: request.snapshotHash,
                checks: request.checks.map((fact) => ({
                  ruleCode: fact.ruleCode,
                  verdict: fact.verdict,
                  measured: fact.measured,
                  threshold: fact.threshold,
                  unit: fact.unit,
                  reasonCode: reasonCode(fact),
                  reason: reasonText(fact),
                  allowedAdviceCodes: allowedAdvice(fact),
                })),
              }),
            },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'dfm_explanation',
              strict: true,
              schema: explanationResponseJsonSchema(request),
            },
          },
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new DfmExplanationError('MODEL_ERROR');
      }
      const parsed = responseSchema.parse(await response.json());
      const first = parsed.choices[0];
      if (!first) throw new DfmExplanationError('MODEL_INVALID_OUTPUT');
      return {
        rawOutput: first.message.content,
        model: parsed.model ?? this.config.model,
        latencyMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error &&
          ['AbortError', 'TimeoutError'].includes(error.name))
      )
        throw new DfmExplanationError('MODEL_TIMEOUT');
      if (error instanceof DfmExplanationError) throw error;
      throw new DfmExplanationError('MODEL_ERROR');
    } finally {
      this.active--;
    }
  }
}
