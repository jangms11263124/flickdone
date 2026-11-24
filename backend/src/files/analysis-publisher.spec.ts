import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { PubSub } from '../pubsub/pubsub';
import { AnalysisPublisher } from './analysis-publisher';

/** 주기 실행 켜기. 발행 자체는 test/analysis-queue.e2e-spec.ts가 실제 DB로 본다 */
describe('AnalysisPublisher 켜기', () => {
  const production = {
    get: () => 'production',
  } as unknown as ConfigService<Env, true>;
  const publisherWith = (configured: boolean) =>
    new AnalysisPublisher({} as Db, { configured } as PubSub, production);

  afterEach(() => jest.restoreAllMocks());

  it('토픽 설정이 없으면 켜지 않고 경고 1줄 (로컬은 워커 --mode local)', async () => {
    const interval = jest.spyOn(globalThis, 'setInterval');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const publisher = publisherWith(false);
    publisher.onApplicationBootstrap();
    expect(interval).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('PUBSUB_TOPIC_ID'),
    );
    await publisher.onModuleDestroy();
  });

  it('설정이 있으면 1초마다 돈다', async () => {
    const interval = jest.spyOn(globalThis, 'setInterval');
    const publisher = publisherWith(true);
    publisher.onApplicationBootstrap();
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 1_000);
    await publisher.onModuleDestroy();
  });
});
