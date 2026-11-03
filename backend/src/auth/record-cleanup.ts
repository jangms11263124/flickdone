import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { loggableError } from '../common/api-exception.filter';
import { IdempotencyService } from '../common/idempotency.service';
import { startPeriodicJob, type PeriodicJob } from '../common/periodic-job';
import type { Env } from '../config/env';
import { GuestCleanup } from './guest-cleanup';
import { LoginThrottleService } from './login-throttle.service';
import { RateLimitService } from './rate-limit.service';

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 24 * 60 * 60_000;

/**
 * 기한 지난 기록 정리 (docs/erd.md 1.6·5.6·5.12·7.3). 매일 창이 지난 호출 제한·로그인 실패 카운터와 만료된 멱등성 키를 지우고,
 * 만료 30일 지난 비회원 세션의 파일·고객 원문과 만료된 빈 비회원 세션을 정리한다.
 * 무엇을 지울지는 각 표를 맡은 서비스가 정한다. 인스턴스가 여러 대여도 조건부 삭제라 결과가 같다.
 * shortcut: 표마다 한 문장으로 지운다(건수 제한 없음), 한 번에 수십만 행이 쌓이면 나눠 지우기
 */
@Injectable()
export class RecordCleanup implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RecordCleanup.name);
  private job: PeriodicJob | undefined;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly rateLimit: RateLimitService,
    private readonly loginThrottle: LoginThrottleService,
    private readonly idempotency: IdempotencyService,
    private readonly guests: GuestCleanup,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    this.job = startPeriodicJob(
      () => this.runOnce(),
      (error) => this.logger.error(`기록 정리 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: INTERVAL_MS },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }

  /** 한 번 정리하고 표마다 지운 행 수를 돌려준다. 표마다 따로 돌아 한 표가 실패해도(0, 로그) 나머지는 지운다 */
  async runOnce() {
    const purge = (what: string, run: () => Promise<number>) =>
      run().catch((error: unknown) => {
        this.logger.error(`${what} 정리 실패: ${loggableError(error)}`);
        return 0;
      });
    const [
      rateLimits,
      loginAttempts,
      idempotencyKeys,
      guestSessions,
      emptyGuestSessions,
    ] = await Promise.all([
      purge('호출 제한', () => this.rateLimit.purgeExpired()),
      purge('로그인 실패', () => this.loginThrottle.purgeExpired()),
      purge('멱등성 키', () => this.idempotency.purgeExpired()),
      purge('비회원 세션', () => this.guests.purgeExpired()),
      purge('빈 비회원 세션', () => this.guests.deleteEmpty()),
    ]);
    const counts = {
      rateLimits,
      loginAttempts,
      idempotencyKeys,
      guestSessions,
      emptyGuestSessions,
    };
    if (Object.values(counts).some(Boolean))
      this.logger.log(
        `기록 정리: 호출 제한 ${rateLimits}, 로그인 실패 ${loginAttempts}, 멱등성 키 ${idempotencyKeys}, 비회원 세션 ${guestSessions}, 빈 비회원 세션 ${emptyGuestSessions}`,
      );
    return counts;
  }
}
