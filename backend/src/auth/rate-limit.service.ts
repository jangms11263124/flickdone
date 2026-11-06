import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';

/** 가장 긴 창(견적 생성 하루 한도). 매일 정리는 이보다 오래된 행만 지운다 */
const MAX_WINDOW_SECONDS = 24 * 60 * 60;

/**
 * 호출 제한 (ERD 5.6). API 인스턴스가 함께 보는 `rate_limit_counters`에 upsert 한 문장으로 센다.
 * 창이 지난 행은 다음 호출이 1로 다시 시작하고, 매일 정리(RecordCleanup)가 지운다
 */
@Injectable()
export class RateLimitService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /**
   * 한 번 세고, 창 안에서 `limit`을 넘으면 `429 RATE_LIMITED` (`details.reason`, 기본 `RATE_LIMIT`).
   * `db`에 업무 트랜잭션을 주면 그 트랜잭션이 롤백될 때 센 것도 되돌린다 (만들어진 것만 셀 때)
   */
  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
    db: Db | Tx = this.db,
    reason = 'RATE_LIMIT',
  ) {
    // 더 긴 창은 매일 정리가 살아 있는 카운터를 지워 한도가 풀린다
    if (windowSeconds > MAX_WINDOW_SECONDS)
      throw new Error(`호출 제한 창은 ${MAX_WINDOW_SECONDS}초 이하여야 합니다`);
    const expired = sql`rate_limit_counters.window_started_at <= now() - make_interval(secs => ${windowSeconds})`;
    const { rows } = await db.execute<{ count: number }>(sql`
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
        { reason },
      );
    }
  }

  /** 가장 긴 창보다 오래된 행을 지우고 그 수를 돌려준다. 세는 중이라 잠긴 행은 건너뛴다 */
  async purgeExpired(): Promise<number> {
    const over = sql`window_started_at <= now() - make_interval(secs => ${MAX_WINDOW_SECONDS})`;
    const result = await this.db.execute(sql`
      DELETE FROM rate_limit_counters
       WHERE counter_key IN (SELECT counter_key FROM rate_limit_counters WHERE ${over} FOR UPDATE SKIP LOCKED)
         AND ${over}`);
    return result.rowCount ?? 0;
  }
}
