import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';

const PUBLISH_TIMEOUT_MS = 10_000;

/** 발행 실패. code만 기록·로그한다 (응답 본문·키를 남기지 않음) */
export class PubSubError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** 분석 요청 발행 (docs/api.md 12.1). 테스트는 이 클래스를 가짜로 바꿔 보낸 메시지를 본다 */
export abstract class PubSub {
  abstract readonly configured: boolean;
  /** 메시지(JSON)들을 한 요청으로 발행한다. 실패하면 PubSubError */
  abstract publish(messages: readonly unknown[]): Promise<void>;
}
export const MODEL_JOB_PUBSUB = Symbol('MODEL_JOB_PUBSUB');

type Connection = { url: string; headers: Record<string, string> };

/** KakaoCloud Pub/Sub v2 REST 발행. Python 워커의 Pull과 같은 인증 헤더를 쓴다 */
@Injectable()
export class KakaoPubSub extends PubSub {
  protected get topicConfigKey():
    'PUBSUB_TOPIC_ID' | 'PUBSUB_MODEL_JOB_TOPIC_ID' {
    return 'PUBSUB_TOPIC_ID';
  }
  private readonly connection: Connection | undefined;
  /** 테스트가 줄인다 */
  timeoutMs = PUBLISH_TIMEOUT_MS;

  constructor(config: ConfigService<Env, true>) {
    super();
    const topic = config.get(this.topicConfigKey, { infer: true });
    const endpoint = config.get('PUBSUB_ENDPOINT', { infer: true });
    const accessKey = config.get('PUBSUB_ACCESS_KEY', { infer: true });
    const secretKey = config.get('PUBSUB_SECRET_KEY', { infer: true });
    // env 검증이 토픽 ID가 있으면 나머지를 요구한다
    if (!topic || !endpoint || !accessKey || !secretKey) return;
    this.connection = {
      // env 검증이 경로 없는 기본 주소만 받는다
      url: new URL(`/v2/topics/${encodeURIComponent(topic)}/publish`, endpoint)
        .href,
      headers: {
        'Content-Type': 'application/json',
        'Credential-ID': accessKey,
        'Credential-Secret': secretKey,
      },
    };
  }

  get configured(): boolean {
    return this.connection !== undefined;
  }

  async publish(messages: readonly unknown[]): Promise<void> {
    if (!this.connection) throw new PubSubError('PUBSUB_NOT_CONFIGURED');
    const body = JSON.stringify({
      messages: messages.map((message) => ({
        data: Buffer.from(JSON.stringify(message)).toString('base64'),
      })),
    });
    let result: unknown;
    try {
      const response = await fetch(this.connection.url, {
        method: 'POST',
        headers: this.connection.headers,
        body,
        redirect: 'manual', // 다른 주소로 키를 보내지 않게
        signal: AbortSignal.timeout(this.timeoutMs), // 본문 읽기까지 묶는다
      });
      if (!response.ok) {
        // 읽지 않은 본문은 연결을 붙잡으므로 버린다
        await response.body?.cancel().catch(() => undefined);
        throw new PubSubError(`PUBSUB_HTTP_${response.status}`);
      }
      result = await response.json();
    } catch (error) {
      if (error instanceof PubSubError) throw error;
      const name = (error as { name?: unknown } | null)?.name;
      if (name === 'TimeoutError') throw new PubSubError('PUBSUB_TIMEOUT');
      if (name === 'SyntaxError')
        throw new PubSubError('PUBSUB_INVALID_RESPONSE');
      throw new PubSubError('PUBSUB_UNAVAILABLE');
    }
    const ids = (result as { messageIds?: unknown } | null)?.messageIds;
    if (!Array.isArray(ids) || ids.length !== messages.length)
      throw new PubSubError('PUBSUB_INVALID_RESPONSE');
  }
}

/** 형상 분석 토픽과 섞지 않는 CPU 단계 전용 발행 연결. */
export class KakaoModelJobPubSub extends KakaoPubSub {
  protected override get topicConfigKey(): 'PUBSUB_MODEL_JOB_TOPIC_ID' {
    return 'PUBSUB_MODEL_JOB_TOPIC_ID';
  }
}
