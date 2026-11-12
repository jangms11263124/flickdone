import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lt, sql } from 'drizzle-orm';
import { loggableError } from '../common/api-exception.filter';
import { startPeriodicJob, type PeriodicJob } from '../common/periodic-job';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { notificationDocuments } from '../db/schema';

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 24 * 60 * 60_000;

/** 메일에 붙인 PDF 저장본을 30일 뒤 지운다 (ERD 7.4 첨부, S15P31D110-362). 조건부 삭제라 인스턴스가 여러 대여도 같다 */
@Injectable()
export class NotificationDocumentCleanup
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationDocumentCleanup.name);
  private job: PeriodicJob | undefined;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    this.job = startPeriodicJob(
      () => this.runOnce(),
      (error) =>
        this.logger.error(`PDF 저장본 정리 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: INTERVAL_MS },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }

  /** 지운 저장본 수 */
  async runOnce(): Promise<number> {
    const deleted = await this.db
      .delete(notificationDocuments)
      .where(
        lt(notificationDocuments.createdAt, sql`now() - interval '30 days'`),
      )
      .returning({ id: notificationDocuments.notificationId });
    if (deleted.length) this.logger.log(`PDF 저장본 정리: ${deleted.length}건`);
    return deleted.length;
  }
}
