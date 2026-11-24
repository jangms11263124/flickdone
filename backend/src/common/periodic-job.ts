import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';

export type PeriodicJob = { stop(): Promise<void> };

/**
 * 주기 작업 (견적 만료·기록 정리). firstMs 뒤 한 번, 그 뒤 everyMs마다 run을 부른다.
 * 앞 회차가 끝나지 않았으면 그 회차는 건너뛰고, 오류는 onError로 넘긴 뒤 다음 회차를 그대로 돈다
 */
export function startPeriodicJob(
  run: () => Promise<unknown>,
  onError: (error: unknown) => void,
  { firstMs, everyMs }: { firstMs: number; everyMs: number },
): PeriodicJob {
  let running: Promise<unknown> | undefined;
  const tick = () => {
    // run이 Promise를 돌려주기 전에 던져도 타이머 밖으로 새어 서버가 죽지 않게
    running ??= Promise.resolve()
      .then(run)
      .catch(onError)
      .finally(() => {
        running = undefined;
      });
  };
  // 배포가 주기보다 잦아도 돌도록 첫 회차는 주기를 기다리지 않는다
  let timer = setTimeout(() => {
    tick();
    timer = setInterval(tick, everyMs);
  }, firstMs);
  return {
    /** 타이머를 끄고 하던 회차는 마친다 (DB 연결이 닫히기 전에) */
    async stop() {
      clearTimeout(timer);
      await running;
    },
  };
}

/**
 * 주기 작업을 도는 서비스의 시작·종료. 서버가 뜨면 startPeriodicJob으로 runOnce를 돌리고, 끝날 때 하던 회차를 마친다.
 * 시험(NODE_ENV=test)에서는 돌리지 않는다(시험은 runOnce를 직접 부른다)
 */
export abstract class PeriodicService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private periodicJob: PeriodicJob | undefined;

  protected constructor(
    private readonly periodicConfig: ConfigService<Env, true>,
    private readonly schedule: { firstMs: number; everyMs: number },
  ) {}

  abstract runOnce(): Promise<unknown>;

  /** 회차 하나가 실패했을 때. 다음 회차는 그대로 돈다 */
  protected abstract runFailed(error: unknown): void;

  onApplicationBootstrap(): void {
    if (this.periodicConfig.get('NODE_ENV', { infer: true }) === 'test') return;
    this.periodicJob = startPeriodicJob(
      () => this.runOnce(),
      (error) => this.runFailed(error),
      this.schedule,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.periodicJob?.stop();
  }
}
