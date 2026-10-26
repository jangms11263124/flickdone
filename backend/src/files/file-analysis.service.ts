import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { lockActor, type AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { analysisJobs, meshAnalyses, uploadedFiles } from '../db/schema';
import { enqueueAnalysis } from './analysis-request';
import {
  FileActors,
  isStaff,
  lockFileActor,
  ownedBy,
  type FileActor,
} from './file-actor';
import {
  analysisView,
  customerRetryable,
  DAILY_CUSTOMER_RETRIES,
  isActive,
  type AnalysisState,
  type Viewer,
} from './file-analysis';
import type { AnalysisResponse } from './files.schema';

type UploadedFile = typeof uploadedFiles.$inferSelect;
type Trigger = 'CUSTOMER_RETRY' | 'OPERATOR_REANALYZE';

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '찾을 수 없습니다');
const inProgress = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'ANALYSIS_IN_PROGRESS',
    '분석이 진행 중입니다',
  );
const notRetryable = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'ANALYSIS_NOT_RETRYABLE',
    '다시 분석할 수 있는 상태가 아닙니다',
  );

function viewerOf(actor: FileActor): Viewer {
  if (actor.kind === 'GUEST') return 'GUEST';
  return isStaff(actor) ? 'STAFF' : 'CUSTOMER';
}

/** 파일당 진행 중 작업 1개 부분 unique에 걸림 (잠금으로 막지만 마지막 방어) */
function isActiveJobConflict(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown; constraint?: unknown } })
    ?.cause;
  return (
    cause?.code === '23505' &&
    cause.constraint === 'analysis_jobs_active_file_uq'
  );
}

/** 분석 상태 조회·재분석 (docs/api.md 3장, ERD 3.6·3.12) */
@Injectable()
export class FileAnalysisService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly actors: FileActors,
  ) {}

  /** GET /files/{fileId}/analysis: 고객은 자기 파일, 운영자·관리자는 전체. 사양서는 404 */
  async get(request: Request, fileId: string): Promise<AnalysisResponse> {
    const actor = await this.actors.resolve(request);
    const viewer = viewerOf(actor);
    const [file] = await this.db
      .select()
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.publicId, fileId),
          viewer === 'STAFF' ? undefined : ownedBy(actor),
        ),
      );
    if (file?.kind !== 'MODEL') throw notFound();
    return analysisView(await this.state(this.db, file), viewer);
  }

  /**
   * POST /files/{fileId}/reanalyze (고객): 워커 오류·대기 시간 초과로 실패하고 계산 가능한 결과가 없는 자기 파일만,
   * 파일당 최근 24시간 3번. 판정 순서: 사양서 404 → 삭제 410 → 진행 중 409 → 대상 아님 409 → 한도 429
   */
  async reanalyze(request: Request, fileId: string): Promise<AnalysisResponse> {
    const actor = await this.actors.customer(request);
    const file = await this.db.transaction(async (tx) => {
      await lockFileActor(tx, actor);
      const locked = await this.lockFile(tx, fileId, actor);
      const state = await this.state(tx, locked);
      if (isActive(state.current)) throw inProgress();
      if (!locked.storageKey || !customerRetryable(state)) throw notRetryable();
      if (state.recentRetries >= DAILY_CUSTOMER_RETRIES)
        throw new ApiError(
          HttpStatus.TOO_MANY_REQUESTS,
          'RATE_LIMITED',
          '이 파일은 오늘 더 다시 분석할 수 없습니다',
          { reason: 'REANALYZE_LIMIT' },
        );
      await this.enqueue(tx, locked, locked.storageKey, 'CUSTOMER_RETRY');
      return locked;
    });
    return this.view(file.id, viewerOf(actor));
  }

  /**
   * POST /admin/files/{fileId}/reanalyze (운영자·관리자): 결과와 상관없이 새 작업. 원본이 남은 3D 파일만 (INVALID 포함).
   * 판정 순서: 사양서 404 → 삭제 410 → 원본 키 없음 409 → 진행 중 409
   */
  async adminReanalyze(
    user: AuthUser,
    fileId: string,
  ): Promise<AnalysisResponse> {
    const file = await this.db.transaction(async (tx) => {
      await lockActor(tx, user);
      const locked = await this.lockFile(tx, fileId);
      if (!locked.storageKey) throw notRetryable();
      const [current] = locked.currentAnalysisJobId
        ? await tx
            .select()
            .from(analysisJobs)
            .where(eq(analysisJobs.id, locked.currentAnalysisJobId))
        : [];
      if (isActive(current ?? null)) throw inProgress();
      await this.enqueue(tx, locked, locked.storageKey, 'OPERATOR_REANALYZE');
      return locked;
    });
    return this.view(file.id, 'STAFF');
  }

  /** 잠금 순서: 주체 → 파일 (ERD 1.5). owner가 없으면 운영자 경로 */
  private async lockFile(
    tx: Tx,
    fileId: string,
    owner?: FileActor,
  ): Promise<UploadedFile> {
    const [file] = await tx
      .select()
      .from(uploadedFiles)
      .where(
        and(
          eq(uploadedFiles.publicId, fileId),
          owner ? ownedBy(owner) : undefined,
        ),
      )
      .for('update');
    if (file?.kind !== 'MODEL') throw notFound();
    if (file.deletedAt || file.purgedAt)
      throw new ApiError(HttpStatus.GONE, 'FILE_DELETED', '삭제된 파일입니다');
    return file;
  }

  private async enqueue(
    tx: Tx,
    file: UploadedFile,
    storageKey: string,
    trigger: Trigger,
  ): Promise<void> {
    try {
      await enqueueAnalysis(
        tx,
        { id: file.id, storageKey, unit: file.unit },
        trigger,
      );
    } catch (error) {
      if (isActiveJobConflict(error)) throw inProgress();
      throw error;
    }
  }

  /** 커밋 뒤 응답: 새 작업이 반영된 상태 */
  private async view(id: string, viewer: Viewer): Promise<AnalysisResponse> {
    const [file] = await this.db
      .select()
      .from(uploadedFiles)
      .where(eq(uploadedFiles.id, id));
    if (!file) throw notFound();
    return analysisView(await this.state(this.db, file), viewer);
  }

  private async state(
    db: Pick<Db, 'select'>,
    file: UploadedFile,
  ): Promise<AnalysisState> {
    const [current] = file.currentAnalysisJobId
      ? await db
          .select()
          .from(analysisJobs)
          .where(eq(analysisJobs.id, file.currentAnalysisJobId))
      : [];
    const successes = await db
      .select({ job: analysisJobs, mesh: meshAnalyses })
      .from(analysisJobs)
      .innerJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
      .where(
        and(
          eq(analysisJobs.fileId, file.id),
          eq(analysisJobs.status, 'SUCCEEDED'),
        ),
      )
      .orderBy(
        sql`${analysisJobs.finishedAt} DESC NULLS LAST`,
        desc(analysisJobs.id),
      );
    const [retries] = await db
      .select({ n: count() })
      .from(analysisJobs)
      .where(
        and(
          eq(analysisJobs.fileId, file.id),
          eq(analysisJobs.trigger, 'CUSTOMER_RETRY'),
          sql`${analysisJobs.queuedAt} > now() - interval '1 day'`,
        ),
      );
    return {
      file,
      current: current ?? null,
      successes,
      recentRetries: retries?.n ?? 0,
    };
  }
}
