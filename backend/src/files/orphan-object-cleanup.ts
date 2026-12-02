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
import { meshAnalyses, uploadedFiles } from '../db/schema';
import {
  describeStorageError,
  ObjectStorage,
  StorageUnavailableError,
} from '../storage/object-storage';

const FIRST_RUN_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** DB가 키를 기록하는 접두어. uploads/는 버킷 수명 규칙이, model-jobs/는 175 후속 정책이 맡는다 */
const PREFIXES = ['files/', 'analyses/'] as const;

/**
 * 고아 객체 정리 (docs/erd.md 3.14). 하루 한 번 files/·analyses/에서 1일 지난 객체를 DB 기록과 대조해 기록 없는 것을 지운다:
 * 롤백된 업로드 복사본, 점유를 잃었거나 analysis_key 충돌에서 진 시도의 출력 파일.
 * 1일 안 된 객체는 아직 커밋 전(복사·분석 중)일 수 있어 건너뛴다. 기록된 키는 삭제 표시된 파일도 남긴다(원본 삭제는 FilePurge).
 * 버킷을 이 DB와 대조하므로 STORAGE_ORPHAN_CLEANUP=1인 배포에서만 돈다 (로컬 DB에 공용 버킷을 붙이면 남의 객체를 지운다).
 * 저장소 장애면 그 회차를 멈추고, 그 밖의 삭제 오류는 그 키만 건너뛴다(다음 회차에 다시 본다).
 * shortcut: 쪽(1000개)마다 키 색인 없이 uploaded_files·mesh_analyses를 대조한다, 행이 수십만이 되면 세 키 칸에 색인 추가
 */
@Injectable()
export class OrphanObjectCleanup
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OrphanObjectCleanup.name);
  private job: PeriodicJob | undefined;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: ObjectStorage,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    if (this.config.get('STORAGE_ORPHAN_CLEANUP', { infer: true }) !== '1')
      return;
    this.job = startPeriodicJob(
      () => this.runOnce(),
      (error) =>
        this.logger.error(`고아 객체 정리 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: DAY_MS },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }

  /** 한 회차를 돌고 지운 객체 수를 돌려준다. 저장소 설정이 없으면 아무것도 하지 않는다 */
  async runOnce(): Promise<number> {
    if (!this.storage.configured) return 0;
    const cutoff = Date.now() - DAY_MS;
    let deleted = 0;
    for (const prefix of PREFIXES) {
      let next: string | null = null;
      do {
        const page = await this.storage.list(prefix, next);
        const old = page.objects
          .filter((object) => object.modifiedAt.getTime() < cutoff)
          .map((object) => object.key);
        for (const key of await this.unrecorded(old))
          if (await this.remove(key)) deleted++;
        next = page.next;
      } while (next);
    }
    if (deleted) this.logger.log(`고아 객체 삭제: ${deleted}개`);
    return deleted;
  }

  /** DB 어디에도 기록되지 않은 키 */
  private async unrecorded(keys: string[]): Promise<string[]> {
    if (!keys.length) return [];
    const { rows } = await this.db.execute<{ key: string }>(sql`
      SELECT k.key FROM unnest(${sql.param(keys)}::text[]) AS k(key)
       WHERE NOT EXISTS (SELECT 1 FROM ${uploadedFiles} WHERE ${uploadedFiles.storageKey} = k.key)
         AND NOT EXISTS (SELECT 1 FROM ${meshAnalyses} WHERE ${meshAnalyses.outputStorageKey} = k.key)
         AND NOT EXISTS (SELECT 1 FROM ${meshAnalyses} WHERE ${meshAnalyses.previewStorageKey} = k.key)`);
    return rows.map((row) => row.key);
  }

  private async remove(key: string): Promise<boolean> {
    try {
      await this.storage.delete(key);
      return true;
    } catch (error) {
      if (error instanceof StorageUnavailableError) throw error;
      this.logger.error(
        `고아 객체 삭제 실패 ${key}: ${describeStorageError(error)}`,
      );
      return false;
    }
  }
}
