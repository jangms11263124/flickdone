import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { PeriodicService, startPeriodicJob } from './periodic-job';

describe('startPeriodicJob', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('처음 firstMs 뒤 한 번, 그 뒤 everyMs마다 돈다', async () => {
    const run = jest.fn().mockResolvedValue(undefined);
    const job = startPeriodicJob(run, jest.fn(), {
      firstMs: 1_000,
      everyMs: 10_000,
    });
    await jest.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledTimes(3);
    await job.stop();
  });

  it('앞 회차가 안 끝났으면 그 회차는 건너뛰고, 실패해도 다음 회차는 돈다', async () => {
    let finish!: () => void;
    const run = jest
      .fn()
      .mockReturnValueOnce(new Promise<void>((r) => (finish = r)))
      .mockRejectedValueOnce(new Error('DB 끊김'))
      .mockResolvedValue(undefined);
    const onError = jest.fn();
    const job = startPeriodicJob(run, onError, { firstMs: 0, everyMs: 10 });
    await jest.advanceTimersByTimeAsync(30);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await jest.advanceTimersByTimeAsync(20);
    expect(run).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenCalledWith(new Error('DB 끊김'));
    await job.stop();
  });

  it('run이 Promise를 돌려주기 전에 던져도 onError로 넘기고 다음 회차를 돈다', async () => {
    const run = jest
      .fn<Promise<void>, []>()
      .mockImplementationOnce(() => {
        throw new Error('설정 없음');
      })
      .mockResolvedValue(undefined);
    const onError = jest.fn();
    const job = startPeriodicJob(run, onError, { firstMs: 0, everyMs: 10 });
    await jest.advanceTimersByTimeAsync(10);
    expect(onError).toHaveBeenCalledWith(new Error('설정 없음'));
    expect(run).toHaveBeenCalledTimes(2);
    await job.stop();
  });

  it('stop은 하던 회차를 기다리고, 그 뒤로는 돌지 않는다 (첫 회차 전에 멈춰도)', async () => {
    let finish!: () => void;
    const run = jest.fn(() => new Promise<void>((r) => (finish = r)));
    const job = startPeriodicJob(run, jest.fn(), { firstMs: 0, everyMs: 10 });
    await jest.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = job.stop().then(() => (stopped = true));
    await jest.advanceTimersByTimeAsync(50);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    await jest.advanceTimersByTimeAsync(50);
    expect(run).toHaveBeenCalledTimes(1);

    const early = jest.fn().mockResolvedValue(undefined);
    await startPeriodicJob(early, jest.fn(), {
      firstMs: 1_000,
      everyMs: 10,
    }).stop();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(early).not.toHaveBeenCalled();
  });
});

describe('PeriodicService (주기 작업 서비스의 시작·종료)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  class Counter extends PeriodicService {
    readonly run = jest.fn().mockResolvedValue(undefined);
    readonly failed = jest.fn();
    constructor(nodeEnv: string) {
      super({ get: () => nodeEnv } as unknown as ConfigService<Env, true>, {
        firstMs: 1_000,
        everyMs: 1_000,
      });
    }
    runOnce() {
      return this.run() as Promise<unknown>;
    }
    protected runFailed(error: unknown) {
      this.failed(error);
    }
  }

  it('서버가 뜨면 주기마다 돌고, 실패는 runFailed로 넘기며, 끝나면 멈춘다', async () => {
    const service = new Counter('production');
    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(999);
    expect(service.run).toHaveBeenCalledTimes(0);
    service.run.mockRejectedValueOnce(new Error('boom'));
    await jest.advanceTimersByTimeAsync(1);
    expect(service.failed).toHaveBeenCalledWith(new Error('boom'));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(service.run).toHaveBeenCalledTimes(2);
    await service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(service.run).toHaveBeenCalledTimes(2);
  });

  it('시험(NODE_ENV=test)에서는 돌지 않는다', async () => {
    const service = new Counter('test');
    service.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(service.run).not.toHaveBeenCalled();
    await service.onModuleDestroy();
  });
});
