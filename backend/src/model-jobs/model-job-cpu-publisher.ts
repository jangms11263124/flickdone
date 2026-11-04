import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type SQL } from 'drizzle-orm';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { AnalysisPublisher } from '../files/analysis-publisher';
import { MODEL_JOB_PUBSUB, PubSub } from '../pubsub/pubsub';
import { MODEL_JOB_CPU_REQUESTED } from './model-jobs.service';

/** 집기·백오프·재발행 펜싱·종료 대기는 기존 발행기를 재사용한다. */
@Injectable()
export class ModelJobCpuPublisher extends AnalysisPublisher {
  constructor(
    @Inject(DRIZZLE) db: Db,
    @Inject(MODEL_JOB_PUBSUB) queue: PubSub,
    config: ConfigService<Env, true>,
  ) {
    super(db, queue, config);
  }
  protected override get eventType(): string {
    return MODEL_JOB_CPU_REQUESTED;
  }
  protected override get topicConfigKey(): string {
    return 'PUBSUB_MODEL_JOB_TOPIC_ID';
  }
  protected override get eligible(): SQL {
    return sql`EXISTS (SELECT 1 FROM model_jobs j WHERE j.id = e.aggregate_id AND j.status IN ('WAITING_CPU', 'CPU_RUNNING'))`;
  }
  protected override published(): Promise<void> {
    // 별도 모델 작업 열을 추가하지 않고 outbox.published_at만 쓴다.
    return Promise.resolve();
  }
}
