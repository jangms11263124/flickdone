import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { loggableError } from '../common/api-exception.filter';
import { startPeriodicJob, type PeriodicJob } from '../common/periodic-job';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { uploadedFiles } from '../db/schema';
import {
  describeStorageError,
  ObjectStorage,
  StorageUnavailableError,
} from '../storage/object-storage';

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 5 * 60_000;
const BATCH = 100;

/**
 * 원본 삭제 (docs/erd.md 1.3). 업무 트랜잭션이 deleted_at을 기록하고 커밋한 파일의 원본 객체를 지우고 purged_at을 기록한다.
 * deleted_at은 되돌리지 않으므로 잠그지 않고 지워도 된다. 출력용 파일·미리보기(analyses/)는 형상 결과라 지우지 않는다.
 * 저장소 장애(StorageUnavailableError)면 그 회차를 멈추고, 그 밖의 오류(권한·객체 잠금 등)는 그 파일을 대상 끝까지 한 바퀴 돈 뒤
 * 다시 본다 → 지워지지 않는 키가 BATCH개를 넘어도 뒤 파일을 막지 않는다 (없는 키 삭제는 성공).
 * shortcut: 인스턴스가 여러 대면 같은 객체를 두 번 지울 수 있다(결과는 같음), 대상이 많아지면 점유 칸 추가
 */
@Injectable()
export class FilePurge implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FilePurge.name);
  private job: PeriodicJob | undefined;
  /** 이번 바퀴에 실패한 파일. 대상을 끝까지 보면 비워 다음 회차에 다시 본다 (재시작하면 처음부터) */
  private readonly failed = new Set<string>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: ObjectStorage,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    this.job = startPeriodicJob(
      () => this.runOnce(),
      (error) => this.logger.error(`원본 삭제 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: INTERVAL_MS },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }

  /** 한 회차를 돌고 purged_at을 기록한 수를 돌려준다. 저장소 설정이 없으면 아무것도 하지 않는다 */
  async runOnce(): Promise<number> {
    if (!this.storage.configured) return 0;
    const files = await this.db
      .select({ id: uploadedFiles.id, storageKey: uploadedFiles.storageKey })
      .from(uploadedFiles)
      .where(
        and(
          isNotNull(uploadedFiles.deletedAt),
          isNull(uploadedFiles.purgedAt),
          this.failed.size
            ? sql`NOT (${uploadedFiles.id} = ANY(${sql.param([...this.failed])}::uuid[]))`
            : undefined,
        ),
      )
      .orderBy(asc(uploadedFiles.deletedAt))
      .limit(BATCH);
    let purged = 0;
    for (const file of files) {
      try {
        // 키가 없으면(complete 전 정리·거절) 지울 원본이 없다
        if (file.storageKey) await this.storage.delete(file.storageKey);
      } catch (error) {
        if (error instanceof StorageUnavailableError) throw error;
        this.logger.error(
          `원본 삭제 실패 ${file.id}: ${describeStorageError(error)}`,
        );
        this.failed.add(file.id);
        continue;
      }
      const result = await this.db
        .update(uploadedFiles)
        .set({ purgedAt: sql`now()` })
        .where(
          and(eq(uploadedFiles.id, file.id), isNull(uploadedFiles.purgedAt)),
        );
      purged += result.rowCount ?? 0;
    }
    if (files.length < BATCH) this.failed.clear();
    if (purged) this.logger.log(`원본 삭제: ${purged}개`);
    return purged;
  }
}
