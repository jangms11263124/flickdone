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
import { sharedModelQueue } from './model-queue';
import {
  assertModelCallAllowed,
  qwenChatResult,
  qwenChatTarget,
  qwenResponseSchema,
} from './qwen-chat';

const prompt = readFileSync(
  join(__dirname, 'assets/keyword-context-r1.md'),
  'utf8',
);
const responseSchema = qwenResponseSchema(20000);
const schema = (() => {
  const json = z.toJSONSchema(keywordJudgementSchema);
  delete json.$schema;
  return json;
})();

/**
 * 판정 전용 기한. 해석 응답 안에서 기다리므로 대기열 대기와 호출을 합쳐 이 안에 끝낸다(실측 최대 2.3초).
 * 넘기면 판정 없이 걸린 것을 모두 남긴다(MR !331 리뷰 P4). 모델 기한이 더 짧으면 그쪽을 따른다
 */
export const KEYWORD_JUDGE_TIMEOUT_MS = 10000;

/**
 * 견적 해석과 같은 Qwen·대기열 설정을 쓴다(qwen-intake.provider.ts). 누적 호출 한도
 * (AI_MVP_MAX_MODEL_CALLS)는 이 판정기가 따로 센다(unlimited면 해제)
 */
@Injectable()
export class QwenKeywordJudge extends KeywordJudge {
  private readonly queue = sharedModelQueue;
  private calls = 0;
  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  async judge(questions: KeywordQuestion[]) {
    const { target, key } = qwenChatTarget(this.config);
    const signal = AbortSignal.timeout(
      Math.min(
        KEYWORD_JUDGE_TIMEOUT_MS,
        this.config.get('AI_MVP_MODEL_TIMEOUT_MS', { infer: true }),
      ),
    );
    return this.queue.run(async () => {
      assertModelCallAllowed(this.calls, this.config);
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
        signal,
      });
      return qwenChatResult(response, responseSchema, this.config, started);
    }, signal);
  }
}
