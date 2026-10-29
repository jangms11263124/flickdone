import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';

const INTERVAL_MS = 30_000;
const BATCH = 100;

/** 실행 중이던 작업이면 운영자가 시간 초과·워커 종료를 구분하게 남긴다 (ERD 3.11 3) */
const leaseExpiredError = sql`CASE WHEN status = 'RUNNING' THEN '점유 만료(시도 ' || attempts || ')' ELSE last_error END`;

/**
 * 분석 작업 감시기 (docs/erd.md 3.11 1~4). 규칙마다 조건부 한 문장이라 인스턴스가 여러 대여도 같은 작업을
 * 두 번 실패·재발행하지 않는다. 워커가 잠근 행은 건너뛰고 다음 회차에 본다
 */
@Injectable()
export class AnalysisWatcher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AnalysisWatcher.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch((error: unknown) =>
          this.logger.error(`분석 작업 감시 실패: ${(error as Error).message}`),
        )
        .finally(() => {
          this.running = undefined;
        });
    }, INTERVAL_MS);
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** 한 번 돌고 실패 처리·재발행한 작업 수를 돌려준다 */
  async runOnce(): Promise<{ failed: number; republished: number }> {
    const failed = await this.fail();
    const republished = await this.republish();
    if (failed)
      this.logger.warn(`분석 작업 ${failed}건 실패 처리(기한 초과·시도 소진)`);
    if (republished) this.logger.log(`분석 요청 ${republished}건 재발행`);
    return { failed, republished };
  }

  /**
   * 1 전체 기한 초과, 2 첫 점유 대기 30분 초과(시도 0번), 3 점유 만료 + 시도 소진 → FAILED.
   * 시도한 적 없으면 QUEUE_TIMEOUT, 있으면 WORKER_ERROR. 끝난 작업마다 완료 신호를 보낸다 (ERD 3.13)
   */
  private async fail(): Promise<number> {
    const result = await this.db.execute(sql`
      WITH failed AS (
        UPDATE analysis_jobs
           SET status = 'FAILED',
               failure_reason = (CASE WHEN attempts = 0 THEN 'QUEUE_TIMEOUT' ELSE 'WORKER_ERROR' END)::analysis_failure_reason,
               last_error = ${leaseExpiredError},
               lease_until = NULL, next_attempt_at = NULL, finished_at = now()
         WHERE id IN (
                 SELECT id FROM analysis_jobs
                  WHERE (status = 'QUEUED' OR (status = 'RUNNING' AND lease_until < now()))
                    AND (job_deadline_at <= now() OR attempts >= max_attempts
                         OR (attempts = 0 AND queue_deadline_at <= now()))
                  ORDER BY job_deadline_at
                  LIMIT ${BATCH}
                    FOR UPDATE SKIP LOCKED)
        RETURNING id)
      SELECT pg_notify('analysis_events', id::text) FROM failed`);
    return result.rows.length;
  }

  /**
   * 3 점유 만료 + 시도 남음, 4 재시도 대기 끝 → outbox 행을 PENDING으로 되돌려 발행기가 다시 보낸다.
   * 마지막 발행 1분 안이면 건너뛴다. 첫 발행 전 1분은 발행기에 맡긴다
   */
  private async republish(): Promise<number> {
    const result = await this.db.execute(sql`
      WITH due AS (
        UPDATE analysis_jobs
           SET last_published_at = now(), last_error = ${leaseExpiredError}
         WHERE id IN (
                 SELECT id FROM analysis_jobs
                  WHERE job_deadline_at > now() -- 기한 지난 작업은 fail()이 끝낸다 (잠김·100건 제한으로 남았어도 보내지 않음)
                    AND ((status = 'RUNNING' AND lease_until < now() AND attempts < max_attempts)
                         OR (status = 'QUEUED' AND COALESCE(next_attempt_at, queued_at) <= now()))
                    AND ((last_published_at IS NULL AND queued_at < now() - interval '1 minute')
                         OR last_published_at < now() - interval '1 minute')
                  ORDER BY queued_at
                  LIMIT ${BATCH}
                    FOR UPDATE SKIP LOCKED)
        RETURNING id)
      UPDATE outbox_events SET status = 'PENDING', available_at = now()
       WHERE event_type = 'ANALYSIS_REQUESTED' AND aggregate_id IN (SELECT id FROM due)
      RETURNING aggregate_id`);
    return result.rows.length;
  }
}
