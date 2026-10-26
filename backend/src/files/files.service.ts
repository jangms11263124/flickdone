import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { analysisJobs, meshAnalyses, uploadedFiles } from '../db/schema';
import {
  CONTENT_TYPES,
  describeStorageError,
  newObjectKey,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
} from '../storage/object-storage';
import { enqueueAnalysis } from './analysis-request';
import {
  FileActors,
  isStaff,
  lockFileActor,
  ownedBy,
  type FileActor,
} from './file-actor';
import {
  downloadUrlQuerySchema,
  fileFormatOf,
  GUEST_FILE_LIMIT,
  MAX_FILE_BYTES,
  uploadUrlRequestSchema,
  type FileResponse,
} from './files.schema';

type UploadedFile = typeof uploadedFiles.$inferSelect;
type AnalysisJob = typeof analysisJobs.$inferSelect;
type RejectReason = NonNullable<UploadedFile['rejectReason']>;

// 호출 제한 (docs/api.md 0장 호출 제한). 비회원은 20개 상한에 먼저 걸리도록 30 이상 (13장 시나리오 8)
const ACTOR_LIMIT = { count: 60, windowSeconds: 60 };
const IP_LIMIT = { count: 120, windowSeconds: 60 };

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '찾을 수 없습니다');
const rejection = (reason: RejectReason) =>
  reason === 'FILE_TOO_LARGE'
    ? new ApiError(
        HttpStatus.PAYLOAD_TOO_LARGE,
        'FILE_TOO_LARGE',
        '100MB 이하 파일만 올릴 수 있습니다',
      )
    : new ApiError(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_FILE_FORMAT',
        '3D 파일은 STL·OBJ, 사양서는 PDF·PNG·JPG만 올릴 수 있습니다',
      );
const uploadNotFound = () =>
  new ApiError(
    HttpStatus.CONFLICT,
    'UPLOAD_NOT_FOUND',
    '업로드가 끝나지 않았습니다. 같은 업로드 URL로 다시 올리거나, 만료됐으면 새로 업로드하세요',
  );

/** complete 트랜잭션 결과: 이미 처리됨 / 크기·형식 거절 / 고정 완료 */
type Completion =
  | { kind: 'settled' }
  | { kind: 'rejected'; reason: RejectReason; uploadKey: string }
  | {
      kind: 'fixed';
      file: UploadedFile;
      job: AnalysisJob | null;
      uploadKey: string;
    };

/** 파일 업로드·조회 (docs/api.md 3장, ERD 3.2) */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly actors: FileActors,
    private readonly storage: ObjectStorage,
    private readonly rate: RateLimitService,
    private readonly keys: AuthKeys,
  ) {}

  /** POST /files/upload-url: 파일 행(UPLOADING) + 형식·크기를 고정한 5분짜리 서명 PUT URL */
  async createUploadUrl(request: Request, body: unknown) {
    const actor = await this.actors.customer(request);
    await this.rate.consume(
      `upload-url:${actor.kind}:${actor.id}`,
      ACTOR_LIMIT.count,
      ACTOR_LIMIT.windowSeconds,
    );
    await this.rate.consume(
      `UPLOAD_URL:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
      IP_LIMIT.count,
      IP_LIMIT.windowSeconds,
    );
    const input = parseBody(uploadUrlRequestSchema, body);
    const format = fileFormatOf(input.fileName, input.kind);
    if (!format) throw rejection('UNSUPPORTED_FILE_FORMAT');
    if (input.sizeBytes > MAX_FILE_BYTES) throw rejection('FILE_TOO_LARGE');

    const uploadKey = newObjectKey('uploads', format);
    const contentType = CONTENT_TYPES[format];
    // 서명 전에 잰다 → 실제 만료보다 늦지 않다
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    // 서명은 네트워크 없이 끝난다. 저장소 설정이 없으면 여기서 503이고 파일 행은 남지 않는다
    const uploadUrl = await this.storage.presignPut(uploadKey, {
      contentType,
      sizeBytes: input.sizeBytes,
    });
    const fileId = publicId('fil');
    await this.db.transaction(async (tx) => {
      await lockFileActor(tx, actor, true);
      if (actor.kind === 'GUEST') {
        const [held] = await tx
          .select({ n: count() })
          .from(uploadedFiles)
          .where(
            and(
              eq(uploadedFiles.guestSessionId, actor.id),
              isNull(uploadedFiles.deletedAt),
            ),
          );
        if ((held?.n ?? 0) >= GUEST_FILE_LIMIT)
          throw new ApiError(
            HttpStatus.TOO_MANY_REQUESTS,
            'RATE_LIMITED',
            '비회원은 파일을 20개까지 올릴 수 있습니다. 로그인하면 더 올릴 수 있습니다',
            { reason: 'GUEST_FILE_LIMIT' },
          );
      }
      await tx.insert(uploadedFiles).values({
        id: uuidv7(),
        publicId: fileId,
        ownerId: actor.kind === 'USER' ? actor.id : null,
        guestSessionId: actor.kind === 'GUEST' ? actor.id : null,
        kind: input.kind,
        format,
        originalName: input.fileName,
        uploadKey,
        unit: input.unit,
      });
    });
    return {
      fileId,
      uploadUrl,
      contentType,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * POST /files/{fileId}/complete (ERD 3.2): UPLOADING → UPLOADED 조건부 갱신으로 이긴 요청만 임시 객체를 확인·복사하고,
   * 같은 트랜잭션에 불변 키와 (3D 파일이면) 분석 작업을 기록한다. 진 요청·재호출은 파일 상태로 답한다
   */
  async complete(request: Request, fileId: string): Promise<FileResponse> {
    const actor = await this.actors.customer(request);
    const done = await this.db.transaction(async (tx): Promise<Completion> => {
      await lockFileActor(tx, actor);
      const [file] = await tx
        .update(uploadedFiles)
        .set({ status: 'UPLOADED' })
        .where(
          and(
            eq(uploadedFiles.publicId, fileId),
            ownedBy(actor),
            eq(uploadedFiles.status, 'UPLOADING'),
            isNull(uploadedFiles.deletedAt),
          ),
        )
        .returning();
      return file ? this.fix(tx, file) : { kind: 'settled' };
    });
    if (done.kind === 'settled') return this.settled(actor, fileId);
    // 임시 객체는 커밋 뒤에 지운다. 실패해도 uploads/ 1일 수명 규칙이 지운다
    await this.storage
      .delete(done.uploadKey)
      .catch((error: unknown) =>
        this.logger.warn(`임시 객체 삭제 실패: ${describeStorageError(error)}`),
      );
    if (done.kind === 'rejected') throw rejection(done.reason);
    return toResponse(done.file, done.job);
  }

  /** GET /files/{fileId}: 고객은 자기 파일만, 운영자·관리자는 모든 파일 */
  async get(request: Request, fileId: string): Promise<FileResponse> {
    const actor = await this.actors.resolve(request);
    const row = await this.find(fileId, isStaff(actor) ? undefined : actor);
    if (!row) throw notFound();
    return toResponse(row.file, row.job);
  }

  /**
   * GET /files/{fileId}/download-url: 3D 뷰어·사양서 확인용 5분짜리 서명 GET URL (불변 키).
   * PREVIEW면 가장 최근 성공 결과의 미리보기 메시, 없으면 원본. 항상 attachment로 내려받게 한다 (ERD 3.3·3.14)
   */
  async downloadUrl(request: Request, fileId: string, query: unknown) {
    const actor = await this.actors.resolve(request);
    const { purpose } = parseBody(downloadUrlQuerySchema, query);
    const row = await this.find(fileId, isStaff(actor) ? undefined : actor);
    if (!row) throw notFound();
    const { file } = row;
    if (file.deletedAt || file.purgedAt)
      throw new ApiError(HttpStatus.GONE, 'FILE_DELETED', '삭제된 파일입니다');
    if (!file.storageKey)
      throw new ApiError(
        HttpStatus.CONFLICT,
        'FILE_NOT_READY',
        '업로드가 끝나지 않은 파일입니다',
      );
    const preview =
      purpose === 'PREVIEW' ? await this.previewKey(file.id) : null;
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    const url = await this.storage.presignGet(preview ?? file.storageKey, {
      // 미리보기 메시 형식은 아직 미정 (docs/api.md 3장) → 내용을 해석하지 않는 형식으로
      contentType: preview
        ? 'application/octet-stream'
        : CONTENT_TYPES[file.format],
      fileName: downloadName(file),
    });
    return {
      url,
      expiresAt: expiresAt.toISOString(),
      source: preview ? 'PREVIEW' : 'ORIGINAL',
    } as const;
  }

  /** 가장 최근 성공 결과(작업 완료 시각 기준)의 미리보기 메시 키 */
  private async previewKey(fileId: string): Promise<string | null> {
    const [latest] = await this.db
      .select({ key: meshAnalyses.previewStorageKey })
      .from(analysisJobs)
      .innerJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
      .where(
        and(
          eq(analysisJobs.fileId, fileId),
          eq(analysisJobs.status, 'SUCCEEDED'),
        ),
      )
      .orderBy(sql`${analysisJobs.finishedAt} DESC NULLS LAST`)
      .limit(1);
    return latest?.key ?? null;
  }

  /** 이긴 complete: 저장소 확인·복사 후 기록. 저장소 장애·임시 객체 없음은 던져서 롤백한다 */
  private async fix(tx: Tx, file: UploadedFile): Promise<Completion> {
    const temp = await this.storage.head(file.uploadKey);
    if (!temp) throw uploadNotFound();
    const reason = rejectReasonOf(temp, file);
    if (reason) {
      await tx
        .update(uploadedFiles)
        .set({ status: 'INVALID', rejectReason: reason, deletedAt: sql`now()` })
        .where(eq(uploadedFiles.id, file.id));
      return { kind: 'rejected', reason, uploadKey: file.uploadKey };
    }
    const storageKey = newObjectKey('files', file.format);
    if (!(await this.storage.copy(file.uploadKey, storageKey)))
      throw uploadNotFound();
    const copy = await this.storage.head(storageKey);
    // 복사본이 없거나 크기가 다르면 파일이 아니라 저장소 문제 → 롤백하고 다시 시도하게 한다 (남은 복사본은 고아 정리)
    if (copy?.sizeBytes !== temp.sizeBytes) throw new StorageUnavailableError();
    const [saved] = await tx
      .update(uploadedFiles)
      .set({ storageKey, sizeBytes: temp.sizeBytes })
      .where(eq(uploadedFiles.id, file.id))
      .returning();
    if (!saved) throw new Error('업로드 파일 기록 실패');
    const job =
      saved.kind === 'MODEL'
        ? await enqueueAnalysis(
            tx,
            { id: saved.id, storageKey, unit: saved.unit },
            'UPLOAD',
          )
        : null;
    return {
      kind: 'fixed',
      file: { ...saved, currentAnalysisJobId: job?.id ?? null },
      job,
      uploadKey: file.uploadKey,
    };
  }

  /** 진 요청·재호출: 저장소를 건드리지 않고 상태로 답한다. 거절된 파일은 처음과 같은 오류, 그 밖에 삭제됐으면 410 */
  private async settled(
    actor: FileActor,
    fileId: string,
  ): Promise<FileResponse> {
    const row = await this.find(fileId, actor);
    if (!row) throw notFound();
    if (row.file.rejectReason) throw rejection(row.file.rejectReason);
    if (row.file.deletedAt)
      throw new ApiError(HttpStatus.GONE, 'FILE_DELETED', '삭제된 파일입니다');
    return toResponse(row.file, row.job);
  }

  /** owner가 없으면(운영자·관리자) 소유와 상관없이 찾는다 */
  private async find(fileId: string, owner?: FileActor) {
    const [row] = await this.db
      .select({ file: uploadedFiles, job: analysisJobs })
      .from(uploadedFiles)
      .leftJoin(
        analysisJobs,
        eq(analysisJobs.id, uploadedFiles.currentAnalysisJobId),
      )
      .where(
        and(
          eq(uploadedFiles.publicId, fileId),
          owner ? ownedBy(owner) : undefined,
        ),
      );
    return row;
  }
}

/** 크기·형식 재확인 (ERD 3.2). 형식은 서명에 고정돼 있지만 저장된 Content-Type으로 한 번 더 본다 */
function rejectReasonOf(
  object: { sizeBytes: number; contentType: string | null },
  file: UploadedFile,
): RejectReason | null {
  if (object.sizeBytes > MAX_FILE_BYTES) return 'FILE_TOO_LARGE';
  const type = object.contentType?.split(';')[0]?.trim().toLowerCase();
  return type === CONTENT_TYPES[file.format] ? null : 'UNSUPPORTED_FILE_FORMAT';
}

// 글자 방향을 바꾸는 문자: 저장 창에서 `fdp.exe`를 `exe.pdf`처럼 보이게 할 수 있다
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/** 다운로드 파일 이름: 원본 이름(정리로 비었으면 fileId.확장자), 글자 방향 제어 문자는 뺀다 */
function downloadName(file: UploadedFile): string {
  const name =
    file.originalName ?? `${file.publicId}.${file.format.toLowerCase()}`;
  return name.replaceAll(BIDI_CONTROLS, '');
}

function toResponse(file: UploadedFile, job: AnalysisJob | null): FileResponse {
  return {
    fileId: file.publicId,
    kind: file.kind,
    format: file.format,
    fileName: file.originalName,
    sizeBytes: file.sizeBytes,
    unit: file.unit,
    status: file.status,
    rejectReason: file.rejectReason,
    deletedAt: file.deletedAt?.toISOString() ?? null,
    createdAt: file.createdAt.toISOString(),
    analysis: job
      ? { status: job.status, failureReason: job.failureReason }
      : null,
  };
}
