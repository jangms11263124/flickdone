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

const INTERVAL_MS = 5 * 60_000;
const BATCH = 500;

/**
 * 업로드 URL을 받고 1시간 안에 complete되지 않은 파일 정리 (docs/api.md 3장 업로드 정리, ERD 1.6·3.2).
 * deleted_at만 기록한다 → 비회원 파일 자리가 풀리고, 늦게 온 complete는 410. 남은 uploads/ 객체는 1일 수명 규칙이 지운다
 */
@Injectable()
export class UploadCleanup implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(UploadCleanup.name);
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
          this.logger.error(`업로드 정리 실패: ${(error as Error).message}`),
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

  /** 한 번 정리하고 정리한 파일 수를 돌려준다. complete 중이라 잠긴 행은 건너뛰고 다음 실행에서 다시 본다 */
  async runOnce(): Promise<number> {
    const result = await this.db.execute(sql`
      UPDATE uploaded_files SET deleted_at = now()
       WHERE id IN (
               SELECT id FROM uploaded_files
                WHERE status = 'UPLOADING' AND deleted_at IS NULL
                  AND created_at < now() - interval '1 hour'
                ORDER BY created_at
                LIMIT ${BATCH}
                  FOR UPDATE SKIP LOCKED)
         AND status = 'UPLOADING' AND deleted_at IS NULL`);
    return result.rowCount ?? 0;
  }
}
