import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { IdempotencyService } from '../common/idempotency.service';
import type { Env } from '../config/env';
import type { GuestCleanup } from './guest-cleanup';
import type { LoginThrottleService } from './login-throttle.service';
import type { RateLimitService } from './rate-limit.service';
import { RecordCleanup } from './record-cleanup';

describe('RecordCleanup', () => {
  it('한 표의 정리가 실패해도 나머지 표는 지우고, 실패한 표는 0으로 로그를 남긴다', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const cleanup = new RecordCleanup(
      {} as ConfigService<Env, true>,
      {
        purgeExpired: () => Promise.reject(new Error('statement timeout')),
      } as unknown as RateLimitService,
      {
        purgeExpired: () => Promise.resolve(2),
      } as unknown as LoginThrottleService,
      {
        purgeExpired: () => Promise.resolve(3),
      } as unknown as IdempotencyService,
      {
        purgeExpired: () => Promise.resolve(4),
        deleteEmpty: () => Promise.resolve(5),
      } as unknown as GuestCleanup,
    );

    expect(await cleanup.runOnce()).toEqual({
      rateLimits: 0,
      loginAttempts: 2,
      idempotencyKeys: 3,
      guestSessions: 4,
      emptyGuestSessions: 5,
    });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('호출 제한 정리 실패'),
    );
    jest.restoreAllMocks();
  });
});
