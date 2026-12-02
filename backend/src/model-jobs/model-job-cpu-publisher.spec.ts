import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { PubSub } from '../pubsub/pubsub';
import { ModelJobCpuPublisher } from './model-job-cpu-publisher';

describe('CPU 발행기 시작', () => {
  afterEach(() => jest.restoreAllMocks());
  it('CPU 토픽 설정이 없으면 주기 실행을 시작하지 않는다', async () => {
    const interval = jest.spyOn(globalThis, 'setInterval');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const config = { get: () => 'production' } as unknown as ConfigService<
      Env,
      true
    >;
    const publisher = new ModelJobCpuPublisher(
      {} as Db,
      { configured: false } as PubSub,
      config,
    );
    publisher.onApplicationBootstrap();
    expect(interval).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('PUBSUB_MODEL_JOB_TOPIC_ID'),
    );
    await publisher.onModuleDestroy();
  });
});
