import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env';
import { sharedModelQueue } from './model-queue';
import { modelCallLimitReached } from './model-call-limit';
import { SPEC_OCR_INSTRUCTION, type SpecImage } from './spec-document';

/** 사양서 쪽 이미지 → 글 전사(F1-04). 해석(IntakeProvider)과 따로 바꿔 끼울 수 있게 분리한다 */
export abstract class SpecTranscriber {
  abstract transcribe(
    images: SpecImage[],
    errors: string[],
  ): Promise<{ rawOutput: string; model: string; latencyMs: number }>;
}

const responseSchema = z.object({
  model: z.string().max(100).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().max(200000) }),
      }),
    )
    .min(1),
});

/**
 * 내부 Qwen VLM(OpenAI 호환, 요청당 이미지 8장). 이미지는 data URL로 보내고 저장소 서명 URL은
 * 넘기지 않는다(ERD 1.7: 사양서와 서명 URL은 내부 AI 서버에만). 외부 백업 API로는 보내지 않는다.
 */
@Injectable()
export class QwenSpecTranscriber extends SpecTranscriber {
  private readonly queue = sharedModelQueue;
  private calls = 0;
  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  async transcribe(images: SpecImage[], errors: string[]) {
    if (this.config.get('AI_MVP_ENABLE_MODEL', { infer: true }) !== '1')
      throw new Error('MODEL_DISABLED');
    const baseUrl = this.config.get('QWEN_BASE_URL', { infer: true });
    const key = this.config.get('QWEN_API_KEY', { infer: true });
    if (!baseUrl || !key) throw new Error('MODEL_NOT_CONFIGURED');
    const target = new URL(baseUrl.replace(/\/$/, '') + '/chat/completions');
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password
    )
      throw new Error('MODEL_NOT_CONFIGURED');
    return this.queue.run(async () => {
      if (
        modelCallLimitReached(
          this.calls,
          this.config.get('AI_MVP_MAX_MODEL_CALLS', { infer: true }),
          this.config.get('AI_MODEL_CALL_LIMIT_MODE', { infer: true }),
        )
      )
        throw new Error('MODEL_CALL_LIMIT');
      this.calls++;
      const content: (
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      )[] = [
        {
          type: 'text',
          text:
            SPEC_OCR_INSTRUCTION +
            (errors.length
              ? `\n이전 전사 검증 실패: ${errors.join('; ')}. 보낸 쪽마다 구분선을 넣어 전체 본문을 다시 전사하세요.`
              : ''),
        },
      ];
      for (const image of images)
        content.push(
          { type: 'text', text: `페이지 ${image.page}` },
          { type: 'image_url', image_url: { url: image.dataUrl } },
        );
      const started = performance.now();
      const response = await fetch(target, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: this.config.get('QWEN_MODEL', { infer: true }),
          messages: [{ role: 'user', content }],
          temperature: 0,
          top_p: 0.9,
          max_tokens: 4000 * images.length,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: AbortSignal.timeout(
          this.config.get('AI_SPEC_TIMEOUT_MS', { infer: true }),
        ),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('MODEL_HTTP_FAILED');
      }
      const parsed = responseSchema.parse(await response.json());
      return {
        rawOutput: parsed.choices[0]!.message.content,
        model:
          parsed.model ??
          this.config.get('QWEN_MODEL', { infer: true }) ??
          'qwen3.8-27b',
        latencyMs: Math.round(performance.now() - started),
      };
    });
  }
}
