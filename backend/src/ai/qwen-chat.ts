import type { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env';
import { modelCallLimitReached } from './model-call-limit';

/**
 * 견적 해석·키워드 판정·사양서 전사가 함께 쓰는 Qwen(OpenAI 호환 /chat/completions) 호출 조각.
 * 요청 본문과 기한은 호출마다 다르므로 각 provider가 만든다
 */

/** Qwen 응답 봉투의 종료 상태와 본문 크기를 확인한다 */
export const qwenResponseSchema = (maxContentLength: number) =>
  z.object({
    model: z.string().max(100).optional(),
    choices: z
      .array(
        z.object({
          finish_reason: z.literal('stop'),
          message: z.object({ content: z.string().max(maxContentLength) }),
        }),
      )
      .min(1),
  });
type QwenResponseSchema = ReturnType<typeof qwenResponseSchema>;

/** 모델을 켰고 주소·키가 맞으면 호출 주소와 키. 아니면 MODEL_DISABLED·MODEL_NOT_CONFIGURED */
export function qwenChatTarget(config: ConfigService<Env, true>): {
  target: URL;
  key: string;
} {
  if (config.get('AI_MVP_ENABLE_MODEL', { infer: true }) !== '1')
    throw new Error('MODEL_DISABLED');
  const baseUrl = config.get('QWEN_BASE_URL', { infer: true });
  const key = config.get('QWEN_API_KEY', { infer: true });
  if (!baseUrl || !key) throw new Error('MODEL_NOT_CONFIGURED');
  const target = new URL(baseUrl.replace(/\/$/, '') + '/chat/completions');
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password
  )
    throw new Error('MODEL_NOT_CONFIGURED');
  return { target, key };
}

/** provider별 누적 호출 수가 한도(AI_MVP_MAX_MODEL_CALLS)에 닿았으면 MODEL_CALL_LIMIT */
export function assertModelCallAllowed(
  calls: number,
  config: ConfigService<Env, true>,
) {
  if (
    modelCallLimitReached(
      calls,
      config.get('AI_MVP_MAX_MODEL_CALLS', { infer: true }),
      config.get('AI_MODEL_CALL_LIMIT_MODE', { infer: true }),
    )
  )
    throw new Error('MODEL_CALL_LIMIT');
}

/** 응답을 확인해 본문·모델 이름·걸린 시간으로. 실패 응답이면 본문을 버리고 MODEL_HTTP_FAILED */
export async function qwenChatResult(
  response: Response,
  schema: QwenResponseSchema,
  config: ConfigService<Env, true>,
  started: number,
) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('MODEL_HTTP_FAILED');
  }
  const parsed = schema.parse(await response.json());
  return {
    rawOutput: parsed.choices[0]!.message.content,
    model:
      parsed.model ??
      config.get('QWEN_MODEL', { infer: true }) ??
      'qwen3.8-27b',
    latencyMs: Math.round(performance.now() - started),
  };
}
