import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Res,
  Logger,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { openApiSchema } from '../common/openapi';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { describeStorageError, ObjectStorage } from '../storage/object-storage';

export const healthReportSchema = z.strictObject({
  status: z.enum(['ok', 'degraded']),
  checks: z.strictObject({
    db: z.enum(['ok', 'error']),
    // not_configured: STORAGE_* 없이 띄운 로컬 등. 상태는 ok로 본다
    storage: z.enum(['ok', 'error', 'not_configured']),
  }),
});
export type HealthReport = z.infer<typeof healthReportSchema>;

const DB_CHECK_TIMEOUT_MS = 2000;
const STORAGE_CHECK_TIMEOUT_MS = 2000;

/** GET /api/v1/health — api.md 2.9. DB·Object Storage를 확인하고 Pub/Sub는 연동 시 추가 */
@ApiTags('기타')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
  ) {}

  @Get()
  @ApiOkResponse({ schema: openApiSchema(healthReportSchema, 'output') })
  @ApiServiceUnavailableResponse({
    description: 'DB·저장소 연결 실패 → status: "degraded"',
    schema: openApiSchema(healthReportSchema, 'output'),
  })
  async check(@Res() res: Response): Promise<void> {
    const report = await this.report();
    res
      .status(
        report.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
      )
      .json(report);
  }

  async report(): Promise<HealthReport> {
    const [db, storage] = await Promise.all([
      this.checkDb(),
      this.checkStorage(),
    ]);
    return {
      status: db === 'ok' && storage !== 'error' ? 'ok' : 'degraded',
      checks: { db, storage },
    };
  }

  private async checkStorage(): Promise<HealthReport['checks']['storage']> {
    if (!this.storage.configured) return 'not_configured';
    try {
      await this.storage.ping(STORAGE_CHECK_TIMEOUT_MS);
      return 'ok';
    } catch (err) {
      this.logger.warn(`저장소 헬스체크 실패: ${describeStorageError(err)}`);
      return 'error';
    }
  }

  private async checkDb(): Promise<'ok' | 'error'> {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error('timeout')),
        DB_CHECK_TIMEOUT_MS,
      ).unref(),
    );
    try {
      await Promise.race([this.db.execute(sql`select 1`), timeout]);
      return 'ok';
    } catch (err) {
      this.logger.warn(`DB 헬스체크 실패: ${(err as Error).message}`);
      return 'error';
    }
  }
}
