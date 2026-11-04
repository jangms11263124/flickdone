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
import { MAX_STAGE_ATTEMPTS } from './gpu-jobs.service';
import { MODEL_JOB_CPU_REQUESTED } from './model-jobs.service';

/** 점유 기한(90초)의 1/6 */
const INTERVAL_MS = 15_000;
const BATCH = 100;
/**
 * 점유 기한이 지나고 이만큼 더 기다린 뒤 되돌린다 (계약 6.1 하트비트 표). 워커는 마지막 하트비트 성공 시각부터
 * 자기 시계로 기한을 재고 스스로 멈추므로, 서버가 되돌리기 전에 옛 실행이 먼저 멈춘다. 워커가 죽으면 기한 + 15~30초 안에 되돌린다
 */
export const LEASE_GRACE_SECONDS = 15;
const expired = sql.raw(
  `lease_until < now() - interval '${LEASE_GRACE_SECONDS} seconds'`,
);

/** GPU를 쓰기 전에 마감이 지난 작업은 대기열 탓이라 문구를 나눈다. 어느 쪽도 자동으로 다시 접수하지 않는다(계약 6.3) */
const TIMEOUT = {
  code: 'TIMEOUT',
  message: '시간 안에 끝내지 못했어요. 다시 시도해 주세요.',
  retryable: true,
};
const QUEUE_TIMEOUT = {
  ...TIMEOUT,
  message:
    '대기 중인 작업이 많아 시간 안에 시작하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
  // 화면이 코드별 문구를 쓰므로 대기열 경우를 상세로 구분한다 (계약 7.2)
  details: { reason: 'QUEUE' },
};
const WORKER_LOST = {
  code: 'WORKER_LOST',
  message: '작업 서버와 연결이 끊겨 끝내지 못했어요. 다시 시도해 주세요.',
  retryable: true,
};

/**
 * 자연어 3D 작업 감시기 (계약 6.3). 규칙마다 조건부 한 문장이라 인스턴스가 여러 대여도 같은 작업을 두 번 처리하지 않는다.
 * 1 접수 후 30분(jobDeadlineAt) 넘김 → TIMEOUT
 * 2 점유 기한 + 15초 지남 + 그 단계 시도 소진 → WORKER_LOST
 * 3 점유 기한 + 15초 지남 + 시도 남음 → GPU는 WAITING_GPU로, CPU는 WAITING_CPU + outbox 재발행(한 문장)
 * 바뀐 작업마다 화면 신호를 보낸다. 워커가 잠근 행은 건너뛰고 다음 회차에 본다
 */
@Injectable()
export class ModelJobWatcher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ModelJobWatcher.name);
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
          this.logger.error(`3D 작업 감시 실패: ${loggableError(error)}`),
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

  async runOnce(): Promise<{ failed: number; requeued: number }> {
    const failed = (await this.timeOut()) + (await this.lose());
    const requeued = await this.requeue();
    if (failed)
      this.logger.warn(`3D 작업 ${failed}건 실패 처리(마감·워커 끊김)`);
    if (requeued) this.logger.log(`3D 작업 ${requeued}건 다시 대기열로`);
    return { failed, requeued };
  }

  private async timeOut(): Promise<number> {
    const result = await this.db.execute(sql`
      WITH failed AS (
        UPDATE model_jobs
           SET status = 'FAILED',
               failure = (CASE WHEN status = 'WAITING_GPU' AND attempts = 0
                               THEN ${JSON.stringify(QUEUE_TIMEOUT)} ELSE ${JSON.stringify(TIMEOUT)} END)::jsonb,
               stage = NULL, attempt_id = NULL, lease_until = NULL,
               updated_at = now(), finished_at = now()
         WHERE id IN (
                 SELECT id FROM model_jobs
                  WHERE status NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')
                    AND job_deadline_at <= now()
                  ORDER BY job_deadline_at
                  LIMIT ${BATCH}
                    FOR UPDATE SKIP LOCKED)
        RETURNING public_id)
      SELECT pg_notify('model_job_events', public_id) FROM failed`);
    return result.rows.length;
  }

  private async lose(): Promise<number> {
    const result = await this.db.execute(sql`
      WITH failed AS (
        UPDATE model_jobs
           SET status = 'FAILED', failure = ${JSON.stringify(WORKER_LOST)}::jsonb,
               stage = NULL, attempt_id = NULL, lease_until = NULL,
               updated_at = now(), finished_at = now()
         WHERE id IN (
                 SELECT id FROM model_jobs
                  WHERE status IN ('GPU_RUNNING', 'CPU_RUNNING')
                    AND ${expired} AND attempts >= ${MAX_STAGE_ATTEMPTS}
                  ORDER BY lease_until
                  LIMIT ${BATCH}
                    FOR UPDATE SKIP LOCKED)
        RETURNING public_id)
      SELECT pg_notify('model_job_events', public_id) FROM failed`);
    return result.rows.length;
  }

  /**
   * 작업을 대기로 돌리고, CPU였던 작업은 outbox 행을 다시 PENDING으로 (발행기가 다시 보낸다). 한 문장이라
   * 중간에 죽어도 "대기로 돌렸는데 아무도 다시 보내지 않는" 작업이 남지 않는다 (MR !134 P2)
   */
  private async requeue(): Promise<number> {
    const result = await this.db.execute<{ id: string }>(sql`
      WITH due AS (
        SELECT id, status = 'CPU_RUNNING' AS was_cpu FROM model_jobs
         WHERE status IN ('GPU_RUNNING', 'CPU_RUNNING')
           AND ${expired} AND attempts < ${MAX_STAGE_ATTEMPTS}
           AND job_deadline_at > now()
         ORDER BY lease_until
         LIMIT ${BATCH}
           FOR UPDATE SKIP LOCKED),
      requeued AS (
        UPDATE model_jobs j
           SET status = (CASE WHEN due.was_cpu THEN 'WAITING_CPU' ELSE 'WAITING_GPU' END)::model_job_status,
               stage = NULL, attempt_id = NULL, lease_until = NULL, updated_at = now()
          FROM due
         WHERE j.id = due.id
        RETURNING j.id, j.public_id, due.was_cpu),
      republished AS (
        UPDATE outbox_events SET status = 'PENDING', available_at = now()
         WHERE event_type = ${MODEL_JOB_CPU_REQUESTED}
           AND aggregate_id IN (SELECT id FROM requeued WHERE was_cpu)
        RETURNING aggregate_id)
      -- 데이터를 바꾸는 WITH는 읽지 않아도 한 번 실행된다 (republished)
      SELECT id, pg_notify('model_job_events', public_id) FROM requeued`);
    return result.rows.length;
  }
}
