import { z } from 'zod';
import { ApiError } from '../common/api-error';
import { ModelQueue, sharedModelQueue } from '../ai/model-queue';
import { parseModelJson } from '../ai/nl3d-json';
import { STATS_ASK_PROMPT } from './stats-sql';

export type StatsSqlAnswer = {
  sql: string | null;
  unsupportedReason: string | null;
  rawOutput: string;
  model: string;
};
export const statsAskUnavailable = (reason: string) =>
  new ApiError(
    503,
    'STATS_ASK_UNAVAILABLE',
    '지금은 통계 질문을 처리할 수 없습니다',
    { reason },
  );

/** 질문 → SQL 한 문장 또는 답할 수 없는 이유. 시험에서는 가짜로 바꾼다 */
export abstract class StatsSqlModel {
  abstract generate(
    question: string,
    today: string,
    signal: AbortSignal,
  ): Promise<StatsSqlAnswer>;
}

const outputSchema = z.strictObject({
  sql: z.string().min(1).max(4000).nullable(),
  unsupportedReason: z.string().min(1).max(300).nullable(),
});
const outputJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['sql', 'unsupportedReason'],
  properties: {
    sql: { type: ['string', 'null'], maxLength: 4000 },
    unsupportedReason: { type: ['string', 'null'], maxLength: 300 },
  },
};
const envelopeSchema = z.object({
  model: z.string().min(1).max(100).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().max(16000) }),
      }),
    )
    .length(1),
});

export type StatsModelConfig = {
  enabled: boolean;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model: string;
};

/**
 * 같은 Qwen 서버를 쓰는 다른 호출과 대기열(sharedModelQueue)을 함께 쓴다. 주소·키·원문 오류는 예외에 담지 않는다.
 * shortcut: Qwen 호출 코드가 공급자마다 따로 있다(해석·3D·DFM 설명). 공용 클라이언트가 생기면 그쪽으로 옮긴다
 */
export class QwenStatsSqlModel extends StatsSqlModel {
  constructor(
    private readonly config: StatsModelConfig,
    private readonly queue: ModelQueue = sharedModelQueue,
  ) {
    super();
  }

  async generate(question: string, today: string, signal: AbortSignal) {
    const { enabled, baseUrl, apiKey, model } = this.config;
    if (!enabled || !baseUrl || !apiKey)
      throw statsAskUnavailable('NOT_CONFIGURED');
    try {
      const response = await this.queue.run(
        () =>
          fetch(baseUrl.replace(/\/$/, '') + '/chat/completions', {
            method: 'POST',
            redirect: 'error',
            signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              temperature: 0,
              max_tokens: 1200,
              chat_template_kwargs: { enable_thinking: false },
              messages: [
                { role: 'system', content: STATS_ASK_PROMPT },
                { role: 'user', content: JSON.stringify({ question, today }) },
              ],
              response_format: {
                type: 'json_schema',
                json_schema: {
                  name: 'stats_sql',
                  strict: true,
                  schema: outputJsonSchema,
                },
              },
            }),
          }).then(async (r) => {
            if (r.ok) return r.text();
            await r.body?.cancel();
            throw new Error('MODEL_UNAVAILABLE');
          }),
        signal,
      );
      if (response.length > 65536) throw new Error('MODEL_OUTPUT_TOO_LARGE');
      const envelope = envelopeSchema.parse(parseModelJson(response));
      const rawOutput = envelope.choices[0]!.message.content;
      const output = outputSchema.parse(parseModelJson(rawOutput));
      // 둘 중 하나만 있어야 한다
      if ((output.sql === null) === (output.unsupportedReason === null))
        throw new Error('MODEL_INVALID_OUTPUT');
      return { ...output, rawOutput, model: envelope.model ?? model };
    } catch {
      throw statsAskUnavailable(
        signal.aborted ? 'MODEL_TIMEOUT' : 'MODEL_FAILED',
      );
    }
  }
}
