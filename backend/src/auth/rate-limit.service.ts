import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';

/**
 * 호출 제한 (ERD 5.6). API 인스턴스가 함께 보는 `rate_limit_counters`에 upsert 한 문장으로 센다.
 * shortcut: 창이 지난 행의 매일 삭제 작업은 아직 없음 (창이 지나면 다음 호출이 1로 다시 시작). 배포 전에 정리 작업 추가
 */
@Injectable()
export class RateLimitService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /** 한 번 세고, 창 안에서 `limit`을 넘으면 `429 RATE_LIMITED` (`reason: RATE_LIMIT`) */
  async consume(key: string, limit: number, windowSeconds: number) {
    const expired = sql`rate_limit_counters.window_started_at <= now() - make_interval(secs => ${windowSeconds})`;
    const { rows } = await this.db.execute<{ count: number }>(sql`
      INSERT INTO rate_limit_counters (counter_key, window_started_at, count)
      VALUES (${key}, now(), 1)
      ON CONFLICT (counter_key) DO UPDATE SET
        count = CASE WHEN ${expired} THEN 1 ELSE rate_limit_counters.count + 1 END,
        window_started_at = CASE WHEN ${expired} THEN now() ELSE rate_limit_counters.window_started_at END
      RETURNING count`);
    if ((rows[0]?.count ?? 0) > limit) {
      throw new ApiError(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        '요청이 너무 많습니다. 잠시 후 다시 시도하세요',
        { reason: 'RATE_LIMIT' },
      );
    }
  }
}
