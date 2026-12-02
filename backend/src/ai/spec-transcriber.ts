import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { sharedModelQueue } from './model-queue';
import {
  assertModelCallAllowed,
  qwenChatResult,
  qwenChatTarget,
  qwenResponseSchema,
} from './qwen-chat';
import { SPEC_OCR_INSTRUCTION, type SpecImage } from './spec-document';

/** 사양서 쪽 이미지 → 글 전사(F1-04). 해석(IntakeProvider)과 따로 바꿔 끼울 수 있게 분리한다 */
export abstract class SpecTranscriber {
  abstract transcribe(
    images: SpecImage[],
    errors: string[],
  ): Promise<{ rawOutput: string; model: string; latencyMs: number }>;
}

const responseSchema = qwenResponseSchema(200000);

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
    const { target, key } = qwenChatTarget(this.config);
    return this.queue.run(async () => {
      assertModelCallAllowed(this.calls, this.config);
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
      return qwenChatResult(response, responseSchema, this.config, started);
    });
  }
}
