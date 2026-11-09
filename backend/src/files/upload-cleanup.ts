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
/** 아직 complete가 끝나지 않은 파일 (UPLOADING, 또는 선점 뒤 복사 중에 끊긴 UPLOADED·키 없음) */
const unfinished = sql`(status = 'UPLOADING' OR (status = 'UPLOADED' AND storage_key IS NULL)) AND deleted_at IS NULL`;
/**
 * 기한이 지난 미완료 파일. 복사 중(UPLOADED·키 없음)은 5분 더 둔다: 1시간이 지나면 UPLOADING 행이 먼저 지워져 그 뒤엔 선점이 없고,
 * 선점은 정리 실행(5분 간격) 사이에만 생기며 복사는 최대 40초(HEAD 5초 + 복사 30초 + HEAD 5초)라 다음 실행 때는 끝나 있다.
 * 그래서 1시간 직전에 선점한 complete를 복사 중에 지우지 않는다
 */
const overdue = sql`deleted_at IS NULL AND (
  (status = 'UPLOADING' AND created_at < now() - interval '1 hour')
  OR (status = 'UPLOADED' AND storage_key IS NULL AND created_at < now() - interval '65 minutes'))`;

/**
 * 업로드 URL을 받고 1시간 안에 complete되지 않은 파일 정리 (docs/api.md 3장 업로드 정리, ERD 1.6·3.2).
 * deleted_at만 기록한다 → 비회원 파일 자리가 풀리고, 늦게 온 complete는 410. 남은 uploads/ 객체는 1일 수명 규칙이 지운다.
 * 견적에 붙지 않은 사양서도 24시간 뒤 같은 방법으로 정리한다. 원본 객체는 FilePurge가 지운다 (ERD 1.3)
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

  /** 한 번 정리하고 정리한 파일 수를 돌려준다. 잠긴 행은 건너뛰고 다음 실행에서 다시 본다 */
  async runOnce(): Promise<{ uploads: number; specs: number }> {
    return { uploads: await this.uploads(), specs: await this.specs() };
  }

  /**
   * complete되지 않은 업로드: UPLOADING(1시간)이거나, complete가 선점한 뒤 복사 중에 끊겨 키 없이 UPLOADED로 남은 파일(1시간 5분) (ERD 3.2).
   * complete가 상태를 바꾸므로 한 문장의 재확인으로 충분하다
   */
  private async uploads(): Promise<number> {
    const result = await this.db.execute(sql`
      UPDATE uploaded_files SET deleted_at = now()
       WHERE id IN (
               SELECT id FROM uploaded_files
                WHERE ${overdue}
                ORDER BY created_at
                LIMIT ${BATCH}
                  FOR UPDATE SKIP LOCKED)
         AND ${unfinished}`);
    return result.rowCount ?? 0;
  }

  /**
   * 올린 지 24시간이 지나도록 견적에 한 번도 붙지 않은 사양서 (ERD 4.3).
   * 붙이기는 파일 행을 잠그기만 하고 바꾸지 않는다 → 잠근 뒤 새 문장으로 다시 확인해야 잠금을 기다리는 사이 붙은 것을 본다 (ERD 1.6)
   * shortcut: 붙은 사양서도 계속 조건 검사 대상이라 5분마다 uploaded_files를 훑는다,
   * 파일이 수만 개가 되면 uploaded_files (created_at) WHERE kind = 'SPEC_DOC' AND deleted_at IS NULL 부분 인덱스 추가
   */
  private async specs(): Promise<number> {
    const unattached = sql`f.kind = 'SPEC_DOC' AND f.deleted_at IS NULL
       AND f.created_at < now() - interval '24 hours'
       AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.spec_file_id = f.id)`;
    return this.db.transaction(async (tx) => {
      const locked = await tx.execute<{ id: string }>(sql`
        SELECT f.id FROM uploaded_files f WHERE ${unattached}
         ORDER BY f.created_at LIMIT ${BATCH}
           FOR UPDATE SKIP LOCKED`);
      if (!locked.rows.length) return 0;
      const result = await tx.execute(sql`
        UPDATE uploaded_files f SET deleted_at = now()
         WHERE f.id = ANY(${sql.param(locked.rows.map((r) => r.id))}::uuid[])
           AND ${unattached}`);
      return result.rowCount ?? 0;
    });
  }
}
