import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { ModelQueue, sharedModelQueue } from './model-queue';
import {
  MODEL_CALL_LIMIT_MODES,
  modelCallLimitReached,
  type ModelCallLimitMode,
} from './model-call-limit';
import {
  Nl3dInterpretationProvider,
  Nl3dModelError,
  type InterpretationInput,
} from './nl3d-interpretation.types';
import { interpretationJsonSchema } from './nl3d-interpretation.validation';
import { parseModelJson } from './nl3d-json';

export type Nl3dModelConfig = {
  enabled: boolean;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  maxCalls: number;
  callLimitMode?: ModelCallLimitMode;
};
const envelopeSchema = z.object({
  model: z.string().min(1).max(100).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().max(64000) }),
      }),
    )
    .length(1),
});
const promptPath = [
  join(__dirname, 'assets/nl3d-interpretation-r4.md'),
  join(__dirname, '../../ai/assets/nl3d-interpretation-r4.md'),
].find(existsSync);
if (!promptPath) throw new Error('3D 해석 프롬프트 파일이 없습니다');
const prompt = readFileSync(promptPath, 'utf8');

/** 주소·키·원문 오류를 예외에 담지 않는다. 해석 재질문은 호출 서비스가 한 번만 결정한다. */
export class QwenNl3dInterpretationProvider extends Nl3dInterpretationProvider {
  private calls = 0;
  private limitReported = false;
  private readonly logger = new Logger(QwenNl3dInterpretationProvider.name);
  /** 실제 전송을 시도한 누적 횟수. 고객용 API로 노출하지 않는다. */
  get attemptedModelCalls(): number {
    return this.calls;
  }
  constructor(
    private readonly config: Nl3dModelConfig,
    private readonly queue: ModelQueue = sharedModelQueue,
  ) {
    super();
    if (!Number.isSafeInteger(config.maxCalls) || config.maxCalls < 1)
      throw new Error('3D 해석 호출 상한은 양의 안전한 정수여야 합니다');
    if (!MODEL_CALL_LIMIT_MODES.includes(config.callLimitMode ?? 'cumulative'))
      throw new Error('3D 해석 호출 제한 모드가 올바르지 않습니다');
  }

  async complete(
    input: InterpretationInput,
    signal: AbortSignal,
    errors: string[],
  ) {
    if (!this.config.enabled || !this.config.baseUrl || !this.config.apiKey)
      throw new Nl3dModelError('MODEL_UNAVAILABLE');
    try {
      const url = new URL(
        this.config.baseUrl.replace(/\/$/, '') + '/chat/completions',
      );
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Nl3dModelError('MODEL_UNAVAILABLE');
      return await this.queue.run(async () => {
        if (
          modelCallLimitReached(
            this.calls,
            this.config.maxCalls,
            this.config.callLimitMode,
          )
        ) {
          if (!this.limitReported) {
            this.limitReported = true;
            this.logger.warn(
              `MODEL_CALL_LIMIT: 3D 해석 누적 호출 ${this.calls}/${this.config.maxCalls}. ` +
                '시간이 지나도 초기화되지 않습니다. 배포 설정과 공급자 재생성 절차를 확인하세요.',
            );
          }
          throw new Nl3dModelError('MODEL_CALL_LIMIT');
        }
        this.calls++;
        const response = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify({
            model: this.config.model,
            temperature: 0,
            max_tokens: 2400,
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              { role: 'system', content: prompt },
              {
                role: 'user',
                // 서버 판단용 칸(sourceOrigin)은 보내지 않는다
                content: JSON.stringify({
                  text: input.text,
                  source: input.source,
                  validationErrors: errors,
                }),
              },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'nl3d_interpretation',
                strict: true,
                schema: interpretationJsonSchema(),
              },
            },
          }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Nl3dModelError('MODEL_UNAVAILABLE');
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Nl3dModelError('MODEL_INVALID_OUTPUT');
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 65536) {
              await reader.cancel();
              throw new Nl3dModelError('MODEL_INVALID_OUTPUT');
            }
            chunks.push(part.value);
          }
        } finally {
          reader.releaseLock();
        }
        const parsed = envelopeSchema.safeParse(
          parseModelJson(Buffer.concat(chunks).toString('utf8')),
        );
        if (!parsed.success) throw new Nl3dModelError('MODEL_INVALID_OUTPUT');
        return {
          rawOutput: parsed.data.choices[0]!.message.content,
          model: parsed.data.model ?? this.config.model,
        };
      }, signal);
    } catch (error) {
      if (signal.aborted) throw new Nl3dModelError('MODEL_TIMEOUT');
      if (error instanceof Nl3dModelError) throw error;
      throw new Nl3dModelError(
        error instanceof SyntaxError || error instanceof z.ZodError
          ? 'MODEL_INVALID_OUTPUT'
          : 'MODEL_UNAVAILABLE',
      );
    }
  }
}
