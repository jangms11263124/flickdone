import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env';
import {
  KeywordJudge,
  keywordJudgementSchema,
  type KeywordQuestion,
} from './keyword-context';
import { modelCallLimitReached } from './model-call-limit';
import { sharedModelQueue } from './model-queue';

const prompt = readFileSync(
  join(__dirname, 'assets/keyword-context-r1.md'),
  'utf8',
);
const responseSchema = z.object({
  model: z.string().max(100).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().max(20000) }),
      }),
    )
    .min(1),
});
const schema = (() => {
  const json = z.toJSONSchema(keywordJudgementSchema);
  delete json.$schema;
  return json;
})();

/** 견적 해석과 같은 Qwen·대기열·호출 한도 설정을 쓴다(qwen-intake.provider.ts) */
@Injectable()
export class QwenKeywordJudge extends KeywordJudge {
  private readonly queue = sharedModelQueue;
  private calls = 0;
  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  async judge(questions: KeywordQuestion[]) {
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
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: JSON.stringify({ questions }) },
          ],
          temperature: 0,
          max_tokens: 2000,
          chat_template_kwargs: { enable_thinking: false },
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'keyword_context', schema },
          },
        }),
        signal: AbortSignal.timeout(
          this.config.get('AI_MVP_MODEL_TIMEOUT_MS', { infer: true }),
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
