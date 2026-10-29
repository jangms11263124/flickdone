import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { loggableError } from '../common/api-exception.filter';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { AnalysisPostProcessor } from './analysis-post-processor';

const INTERVAL_MS = 30_000;
const BATCH = 100;
const POST_PROCESS_BATCH = 10; // 임베딩 호출이 있어 한 회차에 조금씩
const MAX_POST_PROCESS_ATTEMPTS = 3;

/** 실행 중이던 작업이면 운영자가 시간 초과·워커 종료를 구분하게 남긴다 (ERD 3.11 3) */
const leaseExpiredError = sql`CASE WHEN status = 'RUNNING' THEN '점유 만료(시도 ' || attempts || ')' ELSE last_error END`;
/** 5 완료 후처리 미완료: 맡은 곳 없이 끝난 지 1분, 또는 맡은 지 5분(임베딩 제한 30초보다 김)이 지남 */
const postProcessStalled = sql`status IN ('SUCCEEDED', 'FAILED') AND post_process_completed_at IS NULL
  AND ((post_process_started_at IS NULL AND finished_at < now() - interval '1 minute')
       OR post_process_started_at < now() - interval '5 minutes')`;

/**
 * 분석 작업 감시기 (docs/erd.md 3.11). 규칙마다 조건부 한 문장이라 인스턴스가 여러 대여도 같은 작업을
 * 두 번 실패·재발행·재처리하지 않는다. 워커가 잠근 행은 건너뛰고 다음 회차에 본다
 */
@Injectable()
export class AnalysisWatcher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AnalysisWatcher.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private recovering: Promise<unknown> | undefined;
  private stopping = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
    private readonly postProcessor: AnalysisPostProcessor,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce·recoverPostProcessing을 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    const report = (what: string) => (error: unknown) =>
      this.logger.error(`${what} 실패: ${loggableError(error)}`);
    // 5는 임베딩 호출로 몇 분 걸릴 수 있어 1~4를 막지 않게 따로 돈다
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch(report('분석 작업 감시'))
        .finally(() => {
          this.running = undefined;
        });
      this.recovering ??= this.recoverPostProcessing()
        .catch(report('분석 완료 후처리 복구'))
        .finally(() => {
          this.recovering = undefined;
        });
    }, INTERVAL_MS);
  }

  /** 종료가 시작되면 5는 새 작업을 맡지 않는다. 하던 한 건은 마친다 */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    await Promise.all([this.running, this.recovering]);
  }

  /** 1~4를 한 번 돌고 실패 처리·재발행한 작업 수를 돌려준다 */
  async runOnce(): Promise<{ failed: number; republished: number }> {
    const failed = await this.fail();
    const republished = await this.republish();
    if (failed)
      this.logger.warn(`분석 작업 ${failed}건 실패 처리(기한 초과·시도 소진)`);
    if (republished) this.logger.log(`분석 요청 ${republished}건 재발행`);
    return { failed, republished };
  }

  /**
   * 5 완료 후처리 미완료 → 맡은 시각을 다시 찍고 재처리 횟수 +1, 후처리를 다시 한다. 재처리를 3번 쓴 작업은 완료를 찍고 포기.
   * 한 건씩 맡는다: 한꺼번에 맡으면 뒤쪽 작업이 기다리는 사이 5분이 지나 다른 인스턴스가 또 맡을 수 있다.
   * shortcut: 인덱스 없이 끝난 작업을 훑는다, 작업이 수만 건이 되면 (finished_at) 부분 인덱스 추가
   */
  async recoverPostProcessing(): Promise<{ retried: number; gaveUp: number }> {
    const gaveUp = await this.db.execute(sql`
      UPDATE analysis_jobs SET post_process_completed_at = now()
       WHERE id IN (
               SELECT id FROM analysis_jobs
                WHERE ${postProcessStalled} AND post_process_attempts >= ${MAX_POST_PROCESS_ATTEMPTS}
                LIMIT ${BATCH}
                  FOR UPDATE SKIP LOCKED)
      RETURNING id`);
    let retried = 0;
    while (retried < POST_PROCESS_BATCH && !this.stopping) {
      const claimed = await this.db.execute<{ id: string }>(sql`
        UPDATE analysis_jobs
           SET post_process_started_at = now(), post_process_attempts = post_process_attempts + 1
         WHERE id = (
                 SELECT id FROM analysis_jobs
                  WHERE ${postProcessStalled} AND post_process_attempts < ${MAX_POST_PROCESS_ATTEMPTS}
                  ORDER BY finished_at
                  LIMIT 1
                    FOR UPDATE SKIP LOCKED)
        RETURNING id`);
      const [job] = claimed.rows;
      if (!job) break;
      await this.postProcessor.process(job.id);
      retried += 1;
    }
    if (retried) this.logger.log(`분석 완료 후처리 ${retried}건 다시 처리`);
    if (gaveUp.rows.length)
      this.logger.warn(
        `분석 완료 후처리 ${gaveUp.rows.length}건 포기(재처리 ${MAX_POST_PROCESS_ATTEMPTS}번 소진)`,
      );
    return { retried, gaveUp: gaveUp.rows.length };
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
                  -- fail()이 끝낼 작업(전체 기한·첫 대기 기한 초과, 시도 소진)은 잠김·100건 제한으로 남았어도 보내지 않는다
                  WHERE job_deadline_at > now() AND attempts < max_attempts
                    AND (attempts > 0 OR queue_deadline_at > now())
                    AND ((status = 'RUNNING' AND lease_until < now())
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
