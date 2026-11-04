import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { loginAttempts } from '../db/schema';
import {
  LOGIN_DELAY_FIRST_SECONDS,
  LOGIN_DELAY_MAX_SECONDS,
  LOGIN_LIMITS,
  LOGIN_WINDOW_SECONDS,
} from './auth.constants';

export type ThrottleUnit = keyof typeof LOGIN_LIMITS;
export type ThrottleSubject = { unit: ThrottleUnit; key: string };
/** beforeAttempt가 단위마다 남긴 것. 성공하면 이 시도가 건 거부 시간을 되돌릴 때 씀 */
export type ThrottleTicket = ThrottleSubject & { armedDelay: string | null }; // DB 정밀도 그대로(text)

/**
 * 로그인 실패 제한 (ERD 5.5). 계정은 잠그지 않고 단위(IP·이메일+IP·이메일·기기)별로 시도를 늦춘다.
 *
 * 한 단위의 흐름 (한도 5 예):
 * - 1~4번째 시도: 그냥 비밀번호를 확인
 * - 5번째(한도에 닿는 시도): 비밀번호는 확인하되, 같은 문장에서 거부 시간 30초를 미리 건다
 *   → 동시에 들어온 다른 시도는 거부 중으로 보여 비밀번호를 확인하지 못함
 * - 거부 시간 안의 시도: 비밀번호 확인 없이 429. 이 시도는 세지 않는다
 * - 거부 시간이 끝난 뒤 첫 시도: 다시 확인. 실패가 쌓인 만큼 다음 거부 시간을 두 배로(최대 5분)
 * 성공하면 (이메일, IP)·기기 단위는 지우고, 이메일·IP 단위는 올린 1과 이 시도가 건 거부 시간을 되돌린다.
 * 창이 지나고 거부 시간도 끝난 행은 매일 정리(RecordCleanup)가 지운다.
 */
@Injectable()
export class LoginThrottleService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /**
   * 창이 지났고 거부 시간도 끝난 행을 지우고 그 수를 돌려준다. 다음 시도가 어차피 1부터 다시 셀 행이라 결과가 같다.
   * 창이 지났어도 거부 중인 행은 남긴다 (지우면 거부가 일찍 풀림). 로그인 시도 중이라 잠긴 행은 건너뛴다
   */
  async purgeExpired(): Promise<number> {
    const over = sql`window_started_at <= now() - make_interval(secs => ${LOGIN_WINDOW_SECONDS})
                     AND (delay_until IS NULL OR delay_until <= now())`;
    const result = await this.db.execute(sql`
      DELETE FROM login_attempts
       WHERE subject_key IN (SELECT subject_key FROM login_attempts WHERE ${over} FOR UPDATE SKIP LOCKED)
         AND ${over}`);
    return result.rowCount ?? 0;
  }

  /**
   * 한 트랜잭션에서 모든 단위 행을 키 순서로 잠가(교착 방지) 거부 중인지 본다.
   * 하나라도 거부 중이면 아무것도 세지 않고 `429 RATE_LIMITED`(`reason: LOGIN_THROTTLED`)
   * → 거부 중에 누른 시도는 실패 수·거부 시간을 늘리지 않는다.
   * 아니면 단위마다 +1(비밀번호 확인 전)하고, 한도에 닿은 단위는 거부 시간을 미리 건다.
   */
  async beforeAttempt(subjects: ThrottleSubject[]): Promise<ThrottleTicket[]> {
    const sorted = [...subjects].sort((a, b) => a.key.localeCompare(b.key));
    const result = await this.db.transaction(async (tx) => {
      const { rows: locked } = await tx.execute<{ delayed: boolean }>(sql`
        SELECT coalesce(delay_until > now(), false) AS delayed FROM login_attempts
        WHERE subject_key IN (${sql.join(
          sorted.map((s) => sql`${s.key}`),
          sql`, `,
        )})
        ORDER BY subject_key FOR UPDATE`);
      if (locked.some((r) => r.delayed)) return 'BLOCKED' as const;

      const tickets: ThrottleTicket[] = [];
      for (const subject of sorted) {
        const limit = LOGIN_LIMITS[subject.unit];
        const expired = sql`la.window_started_at <= now() - make_interval(secs => ${LOGIN_WINDOW_SECONDS})`;
        const count = sql`(CASE WHEN ${expired} THEN 1 ELSE la.failed_count + 1 END)`;
        const backoff = sql`least(${LOGIN_DELAY_FIRST_SECONDS} * power(2, ${count} - ${limit}), ${LOGIN_DELAY_MAX_SECONDS})`;
        const { rows } = await tx.execute<{ delay_until: string | null }>(sql`
          INSERT INTO login_attempts AS la (subject_key, failed_count, window_started_at)
          VALUES (${subject.key}, 1, now())
          ON CONFLICT (subject_key) DO UPDATE SET
            failed_count = ${count},
            window_started_at = CASE WHEN ${expired} THEN now() ELSE la.window_started_at END,
            delay_until = CASE WHEN ${count} >= ${limit} THEN now() + make_interval(secs => ${backoff}) END
          RETURNING la.delay_until::text AS delay_until`);
        tickets.push({ ...subject, armedDelay: rows[0]?.delay_until ?? null });
      }
      return tickets;
    });
    if (result === 'BLOCKED') {
      throw new ApiError(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요',
        { reason: 'LOGIN_THROTTLED' },
      );
    }
    return result;
  }

  /** 로그인 성공: (이메일, IP)·기기 단위는 지우고, 이메일·IP 단위는 올린 1과 이 시도가 건 거부 시간을 되돌린다 */
  async onSuccess(tickets: ThrottleTicket[]): Promise<void> {
    const reset = tickets
      .filter((t) => t.unit === 'EMAIL_IP' || t.unit === 'DEVICE')
      .map((t) => t.key);
    if (reset.length > 0) {
      await this.db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.subjectKey, reset));
    }
    for (const t of tickets) {
      if (t.unit !== 'EMAIL' && t.unit !== 'IP') continue;
      await this.db
        .update(loginAttempts)
        .set({
          failedCount: sql`greatest(${loginAttempts.failedCount} - 1, 0)`,
        })
        .where(eq(loginAttempts.subjectKey, t.key));
      if (t.armedDelay) {
        // 그 사이 다른 시도가 더 긴 거부 시간을 걸었으면 건드리지 않음
        await this.db
          .update(loginAttempts)
          .set({ delayUntil: null })
          .where(
            and(
              eq(loginAttempts.subjectKey, t.key),
              sql`${loginAttempts.delayUntil} = ${t.armedDelay}::timestamptz`,
            ),
          );
      }
    }
  }
}
