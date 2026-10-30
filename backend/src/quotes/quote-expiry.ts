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
import { startPeriodicJob, type PeriodicJob } from '../common/periodic-job';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { quotedPastExpiry } from './quote-expiry-rule';

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 60 * 60_000;

/**
 * 견적 만료 작업 (docs/erd.md 4.17). 1시간마다 기한이 지난 QUOTED를 EXPIRED로 바꾸고 견적마다 화면 신호(7.5)를 보낸다.
 * 요청은 이 작업 전에도 기한을 직접 보므로(isQuoteExpired) 늦게 돌아도 만료된 견적을 살 수 없다
 */
@Injectable()
export class QuoteExpiry implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(QuoteExpiry.name);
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
      (error) => this.logger.error(`견적 만료 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: INTERVAL_MS },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }

  /** 한 번 돌고 만료한 견적 수를 돌려준다. 다른 요청(구매·조회)이 잠근 견적은 건너뛰고 다음 회차에 본다 */
  async runOnce(): Promise<number> {
    const result = await this.db.execute(sql`
      WITH expired AS (
        UPDATE quotes SET status = 'EXPIRED', updated_at = now()
         WHERE id IN (SELECT id FROM quotes WHERE ${quotedPastExpiry} FOR UPDATE SKIP LOCKED)
           AND ${quotedPastExpiry}
        RETURNING quote_no)
      SELECT pg_notify('quote_events', quote_no) FROM expired`);
    if (result.rows.length)
      this.logger.log(`견적 ${result.rows.length}건 만료`);
    return result.rows.length;
  }
}
