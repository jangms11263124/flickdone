import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import type { AnalysisPostProcessor } from './analysis-post-processor';
import { AnalysisWatcher } from './analysis-watcher';

/** 주기 실행. 규칙 자체는 test/analysis-queue·analysis-events.e2e-spec.ts가 실제 DB로 본다 */
describe('AnalysisWatcher 주기 실행', () => {
  const production = {
    get: () => 'production',
  } as unknown as ConfigService<Env, true>;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('5가 오래 걸려도 1~4는 30초마다 돈다 (5는 끝날 때까지 다시 시작하지 않음)', async () => {
    const watcher = new AnalysisWatcher(
      {} as Db,
      production,
      {} as AnalysisPostProcessor,
    );
    const runOnce = jest
      .spyOn(watcher, 'runOnce')
      .mockResolvedValue({ failed: 0, republished: 0 });
    let finish!: () => void;
    const recover = jest
      .spyOn(watcher, 'recoverPostProcessing')
      .mockReturnValue(
        new Promise((resolve) => {
          finish = () => resolve({ retried: 0, gaveUp: 0 });
        }),
      );

    watcher.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(30_000 * 3);
    expect(runOnce).toHaveBeenCalledTimes(3);
    expect(recover).toHaveBeenCalledTimes(1);

    const destroyed = watcher.onModuleDestroy();
    finish();
    await destroyed;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(runOnce).toHaveBeenCalledTimes(3); // 종료 뒤에는 돌지 않음
  });
});
