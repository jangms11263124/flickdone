import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type SQL } from 'drizzle-orm';
import { loggableError } from '../common/api-exception.filter';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { PubSub, PubSubError } from '../pubsub/pubsub';

const POLL_MS = 1_000;
const BATCH = 10;
const SHUTDOWN_WAIT_MS = 15_000; // 발행 호출(10초) + 결과 기록

/**
 * 분석 요청 발행기 (docs/erd.md 3장 구성). 업로드 완료·재분석·감시기가 쌓은 PENDING outbox를 Pub/Sub에 보낸다.
 * 집은 행은 30초 동안 다른 발행기가 집지 않는다. 발행 중 죽으면 30초 뒤 다시 보낸다 (중복은 워커의 작업 점유가 막음)
 */
@Injectable()
export class AnalysisPublisher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(this.constructor.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    @Inject(DRIZZLE) protected readonly db: Db,
    private readonly pubsub: PubSub,
    private readonly config: ConfigService<Env, true>,
  ) {}

  protected get eventType(): string {
    return 'ANALYSIS_REQUESTED';
  }
  protected get topicConfigKey(): string {
    return 'PUBSUB_TOPIC_ID';
  }
  protected get eligible(): SQL {
    return sql`EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.id = e.aggregate_id AND j.status IN ('QUEUED', 'RUNNING'))`;
  }
  protected async published(ids: string[]): Promise<void> {
    await this.db.execute(
      sql`UPDATE analysis_jobs SET last_published_at = now() WHERE id = ANY(${sql.param(ids)}::uuid[])`,
    );
  }

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    if (!this.pubsub.configured) {
      this.logger.warn(
        `${this.topicConfigKey}가 없어 분석 요청 발행기를 켜지 않음`,
      );
      return;
    }
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch((error: unknown) =>
          this.logger.error(`분석 요청 발행 실패: ${loggableError(error)}`),
        )
        .finally(() => {
          this.running = undefined;
        });
    }, POLL_MS);
  }

  /** 보내는 중인 결과를 DB 연결이 닫히기 전에 기록한다. 못 기다리면 30초 뒤 다시 보낼 뿐이라 최대 15초만 */
  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    let timer: NodeJS.Timeout | undefined;
    const capped = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SHUTDOWN_WAIT_MS);
    });
    await Promise.race([this.running, capped]);
    clearTimeout(timer);
  }

  /** 한 묶음(최대 10건)을 한 요청으로 발행하고 발행한 수를 돌려준다. 실패하면 0 */
  async runOnce(): Promise<number> {
    // 끝난 작업은 보내지 않는다 (워커가 받아도 버림). 남은 행은 shortcut: 정리하지 않음, 쌓이면 정리 작업 추가
    const claimed = await this.db.execute<{
      id: string;
      payload: unknown;
      claimed: string;
    }>(sql`
      UPDATE outbox_events SET available_at = now() + interval '30 seconds'
       WHERE id IN (
               SELECT e.id FROM outbox_events e
                WHERE e.status = 'PENDING' AND e.event_type = ${this.eventType}
                  AND e.available_at <= now()
                  AND ${this.eligible}
                ORDER BY e.available_at
                LIMIT ${BATCH}
                  FOR UPDATE SKIP LOCKED)
      RETURNING id, payload, available_at::text AS claimed`);
    const [first] = claimed.rows;
    if (!first) return 0;
    // 집은 표시. 그사이 감시기가 행을 다시 PENDING(발행 가능 시각 = 지금)으로 되돌렸으면 결과를 덮어쓰지 않는다
    const mine = sql`id = ANY(${sql.param(claimed.rows.map((row) => row.id))}::uuid[])
                     AND status = 'PENDING' AND available_at = ${first.claimed}::timestamptz`;
    try {
      await this.pubsub.publish(claimed.rows.map((row) => row.payload));
    } catch (error) {
      const code = error instanceof PubSubError ? error.code : 'PUBLISH_FAILED';
      // n번째 실패 뒤 5초·30초, 3번째부터 60초 뒤 다시 (SET의 publish_attempts는 갱신 전 값)
      await this.db.execute(sql`
        UPDATE outbox_events
           SET publish_attempts = publish_attempts + 1, last_error = ${code},
               available_at = now() + CASE publish_attempts WHEN 0 THEN interval '5 seconds'
                                                            WHEN 1 THEN interval '30 seconds'
                                                            ELSE interval '60 seconds' END
         WHERE ${mine}`);
      this.logger.warn(`분석 요청 ${claimed.rows.length}건 발행 실패: ${code}`);
      return 0;
    }
    // 두 문장으로 나눈다: 한 문장이 outbox → 작업 순으로 잠그면 감시기 재발행(작업 → outbox 순)과 교착한다.
    // 사이에 죽어 발행 시각이 빠지면 감시기가 한 번 더 보낼 뿐이다 (중복은 워커의 작업 점유가 막음)
    const sent = await this.db.execute<{ aggregate_id: string }>(sql`
      UPDATE outbox_events
         SET status = 'PUBLISHED', published_at = now(),
             publish_attempts = publish_attempts + 1, last_error = NULL
       WHERE ${mine}
      RETURNING aggregate_id`);
    await this.published(sent.rows.map((row) => row.aggregate_id));
    return claimed.rows.length;
  }
}
