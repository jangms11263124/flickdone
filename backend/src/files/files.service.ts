import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { analysisJobs, modelJobs, uploadedFiles } from '../db/schema';
import {
  CONTENT_TYPES,
  describeStorageError,
  DOWNLOAD_URL_TTL_SECONDS,
  newObjectKey,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
} from '../storage/object-storage';
import { enqueueAnalysis } from './analysis-request';
import { successfulResults } from './analysis-results';
import {
  customerMayDownload,
  fileDownloadNotAllowed,
  previewPending,
  previewUnavailable,
} from './download-lock';
import {
  FileActors,
  isStaff,
  lockFileActor,
  ownedBy,
  visibleTo,
  type FileActor,
} from './file-actor';
import { fileDeleted, fileNotFound, fileNotReady } from './file-errors';
import {
  downloadUrlQuerySchema,
  fileFormatOf,
  fileRenameRequestSchema,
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

/** complete 결과: 이미 처리됨 / 크기·형식 거절 / 고정 완료 */
type Completion =
  | { kind: 'settled' }
  | { kind: 'rejected'; reason: RejectReason }
  | { kind: 'fixed'; file: UploadedFile; job: AnalysisJob | null };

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
      `upload-url:IP:${this.keys.subjectHash(request.ip ?? 'unknown')}`,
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
   * POST /files/{fileId}/complete (ERD 3.2): UPLOADING → UPLOADED 조건부 갱신으로 이긴 요청만 선점한 뒤,
   * 잠금과 DB 연결을 놓은 채 임시 객체를 확인·복사하고, 두 번째 트랜잭션에 불변 키와 (3D 파일이면) 분석 작업을 기록한다.
   * 진 요청·재호출은 파일 상태로 답한다 (복사 중이면 UPLOADED·키 없음 → 409 FILE_NOT_READY)
   */
  async complete(request: Request, fileId: string): Promise<FileResponse> {
    const actor = await this.actors.customer(request);
    const file = await this.db.transaction(async (tx) => {
      await lockFileActor(tx, actor);
      const [claimed] = await tx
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
      return claimed;
    });
    const done = file ? await this.fix(file) : { kind: 'settled' as const };
    if (done.kind === 'settled') return this.settled(actor, fileId);
    // 임시 객체는 기록 뒤에 지운다. 실패해도 uploads/ 1일 수명 규칙이 지운다
    await this.storage
      .delete(file!.uploadKey)
      .catch((error: unknown) =>
        this.logger.warn(`임시 객체 삭제 실패: ${describeStorageError(error)}`),
      );
    if (done.kind === 'rejected') throw rejection(done.reason);
    return toResponse(done.file, done.job);
  }

  /** GET /files/{fileId}: 고객은 자기 파일만, 운영자·관리자는 모든 파일 */
  async get(request: Request, fileId: string): Promise<FileResponse> {
    const actor = await this.actors.resolve(request);
    const row = await this.find(fileId, visibleTo(actor));
    if (!row) throw fileNotFound();
    return toResponse(row.file, row.job);
  }

  /**
   * PATCH /files/{fileId}: 자기 모델 파일 이름 바꾸기 (QA 8번). 견적·주문 상태와 상관없이 바꾼다(견적·주문은 fileId로 이름을 읽음).
   * 확장자는 업로드 때 정한 형식대로 서버가 붙인다(다운로드 Content-Disposition 이름).
   * 판정 순서: 남의 파일·사양서 404 → 본문 400 → 삭제·정리 410 (docs/api.md 0장 처리 순서)
   */
  async rename(
    request: Request,
    fileId: string,
    body: unknown,
  ): Promise<FileResponse> {
    const actor = await this.actors.customer(request);
    await this.db.transaction(async (tx) => {
      // 잠금 순서: 주체 → 파일 (ERD 1.5). 정리가 이름을 비우는 것과 겹치지 않게 파일 행을 잠근 뒤 삭제를 본다
      await lockFileActor(tx, actor);
      const [file] = await tx
        .select()
        .from(uploadedFiles)
        .where(and(eq(uploadedFiles.publicId, fileId), ownedBy(actor)))
        .for('update');
      if (file?.kind !== 'MODEL') throw fileNotFound();
      const { name } = parseBody(fileRenameRequestSchema, body);
      if (file.deletedAt || file.purgedAt) throw fileDeleted();
      await tx
        .update(uploadedFiles)
        .set({ originalName: `${name}.${file.format.toLowerCase()}` })
        .where(eq(uploadedFiles.id, file.id));
    });
    const row = await this.find(fileId, ownedBy(actor));
    if (!row) throw fileNotFound();
    return toResponse(row.file, row.job);
  }

  /**
   * GET /files/{fileId}/download-url: 서명 GET URL (불변 키). 3D 뷰어용 PREVIEW는 5분, 원본 내려받기(사양서·모델 파일)는 1시간.
   * PREVIEW면 가장 최근 성공 결과의 미리보기 메시, 없으면 원본. 항상 attachment로 내려받게 한다 (ERD 3.3·3.14, 5차 QA 24번).
   * 판정 순서: 404 → 410 → 409 → 403 FILE_DOWNLOAD_NOT_ALLOWED (고객이 직접 올리지 않은 파일의 원본, S15P31D110-452).
   * 고객이 직접 올리지 않은 파일의 PREVIEW는 줄인 미리보기 메시만 준다. 아직 분석 중이면 409 FILE_NOT_READY(뷰어가 다시 묻는다),
   * 분석이 끝났는데 메시가 없으면 409 PREVIEW_UNAVAILABLE (원본으로 넘어가지 않는다)
   */
  async downloadUrl(request: Request, fileId: string, query: unknown) {
    const actor = await this.actors.resolve(request);
    const { purpose } = parseBody(downloadUrlQuerySchema, query);
    const row = await this.find(fileId, visibleTo(actor));
    if (!row) throw fileNotFound();
    const { file } = row;
    if (file.deletedAt) throw fileDeleted();
    if (!file.storageKey) throw fileNotReady();
    // 고객은 직접 올린 파일만 원본을 받는다(말로 만든 결과 · 작품 복사본 거절). 뷰어용 PREVIEW는 막지 않는다
    if (purpose !== 'PREVIEW' && !isStaff(actor) && !customerMayDownload(file))
      throw fileDownloadNotAllowed();
    const preview =
      purpose === 'PREVIEW' ? await this.previewFor(actor, row) : null;
    const modelResult =
      purpose === 'PREVIEW' ? await this.isModelResult(file) : false;
    const { url, expiresAt } = await this.signedGet(
      file,
      file.storageKey,
      preview,
      purpose,
    );
    return {
      url,
      expiresAt,
      source: preview ? 'PREVIEW' : 'ORIGINAL',
      ...(modelResult && { upAxis: 'Z' as const }),
    } as const;
  }

  /**
   * PREVIEW로 줄 미리보기 메시 키. null이면 원본을 준다.
   * 고객이 직접 올리지 않은 파일은 고객에게 원본으로 넘어가지 않고 409를 던진다(분석 중 FILE_NOT_READY, 끝났는데 메시 없음 PREVIEW_UNAVAILABLE)
   */
  private async previewFor(
    actor: FileActor,
    row: { file: UploadedFile; job: AnalysisJob | null },
  ): Promise<string | null> {
    const { file } = row;
    // 운영자·관리자는 고객이 직접 올리지 않은 파일도 원본을 받을 수 있어, 이 파일들은 지금처럼 원본으로 본다.
    // 분석 미리보기는 중심을 원점으로 옮겨 저장해 검토 화면의 측정 위치 점(원본 좌표)과 어긋나기 때문이다 (S15P31D110-452)
    if (isStaff(actor) && !customerMayDownload(file)) return null;
    const preview = await this.previewKey(file.id);
    if (preview || isStaff(actor) || customerMayDownload(file)) return preview;
    const status = row.job?.status;
    throw status === 'QUEUED' || status === 'RUNNING'
      ? previewPending()
      : previewUnavailable();
  }

  /** 말로 만들기 결과 모델이면 Z-up을 알린다. 원본·분석 미리보기 모두 같은 Z-up 좌표를 쓴다. 이름이나 저장소 키로 출처를 추측하지 않는다 */
  private async isModelResult(file: UploadedFile): Promise<boolean> {
    if (file.kind !== 'MODEL') return false;
    const [modelResult] = await this.db
      .select({ id: modelJobs.id })
      .from(modelJobs)
      .where(eq(modelJobs.resultFileId, file.id))
      .limit(1);
    return modelResult !== undefined;
  }

  /**
   * 서명 GET URL. 미리보기 메시 키가 있으면 그것, 없으면 원본(storageKey)을 준다.
   * 미리보기 메시는 원본 형식과 상관없이 binary STL이다 (docs/api.md 3장, AI 112)
   */
  private async signedGet(
    file: UploadedFile,
    storageKey: string,
    preview: string | null,
    purpose: z.infer<typeof downloadUrlQuerySchema>['purpose'],
  ) {
    const previewMesh = Boolean(preview);
    // 뷰어가 바로 여는 미리보기는 5분, 사람이 내려받는 원본은 큰 파일·다시 열기를 생각해 1시간
    const ttlSeconds =
      purpose === 'PREVIEW' ? SIGNED_URL_TTL_SECONDS : DOWNLOAD_URL_TTL_SECONDS;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const url = await this.storage.presignGet(preview ?? storageKey, {
      contentType: previewMesh ? CONTENT_TYPES.STL : CONTENT_TYPES[file.format],
      fileName: previewMesh ? previewName(file) : downloadName(file),
      expiresInSeconds: ttlSeconds,
    });
    return { url, expiresAt: expiresAt.toISOString() };
  }

  /** 가장 최근 성공 결과의 미리보기 메시 키 */
  private async previewKey(fileId: string): Promise<string | null> {
    const [latest] = await successfulResults(this.db, fileId).limit(1);
    return latest?.mesh.previewStorageKey ?? null;
  }

  /**
   * 이긴 complete: DB 연결 없이 저장소를 확인·복사하고 기록한다. 저장소 장애·임시 객체 없음은 UPLOADING으로 되돌리고 던진다.
   * 복사 중 프로세스가 죽으면 UPLOADED·키 없음으로 남고, 업로드 정리(1시간 5분)가 지운다 (ERD 3.2)
   */
  private async fix(file: UploadedFile): Promise<Completion> {
    // 선점한 상태 그대로일 때만 기록한다 (그 사이 탈퇴·정리로 삭제됐으면 건드리지 않음)
    const claimed = and(
      eq(uploadedFiles.id, file.id),
      eq(uploadedFiles.status, 'UPLOADED'),
      isNull(uploadedFiles.storageKey),
      isNull(uploadedFiles.deletedAt),
    );
    try {
      const temp = await this.storage.head(file.uploadKey);
      if (!temp) throw uploadNotFound();
      const reason = rejectReasonOf(temp, file);
      if (reason) {
        const [rejected] = await this.db
          .update(uploadedFiles)
          .set({
            status: 'INVALID',
            rejectReason: reason,
            deletedAt: sql`now()`,
          })
          .where(claimed)
          .returning({ id: uploadedFiles.id });
        return rejected ? { kind: 'rejected', reason } : { kind: 'settled' };
      }
      const storageKey = newObjectKey('files', file.format);
      if (!(await this.storage.copy(file.uploadKey, storageKey)))
        throw uploadNotFound();
      const copy = await this.storage.head(storageKey);
      // 복사본이 없거나 크기가 다르면 파일이 아니라 저장소 문제 → 되돌리고 다시 시도하게 한다 (남은 복사본은 고아 정리)
      if (copy?.sizeBytes !== temp.sizeBytes)
        throw new StorageUnavailableError();
      return await this.db.transaction(async (tx): Promise<Completion> => {
        const [saved] = await tx
          .update(uploadedFiles)
          .set({ storageKey, sizeBytes: temp.sizeBytes })
          .where(claimed)
          .returning();
        if (!saved) return { kind: 'settled' };
        const job =
          saved.kind === 'MODEL'
            ? await enqueueAnalysis(
                tx,
                {
                  id: saved.id,
                  storageKey,
                  unit: saved.unit,
                  uploadKey: saved.uploadKey,
                },
                'UPLOAD',
              )
            : null;
        return {
          kind: 'fixed',
          file: { ...saved, currentAnalysisJobId: job?.id ?? null },
          job,
        };
      });
    } catch (error) {
      await this.db
        .update(uploadedFiles)
        .set({ status: 'UPLOADING' })
        .where(claimed)
        .catch((e: unknown) =>
          this.logger.warn(`선점 되돌리기 실패: ${describeStorageError(e)}`),
        );
      throw error;
    }
  }

  /**
   * 진 요청·재호출: 저장소를 건드리지 않고 상태로 답한다. 거절된 파일은 처음과 같은 오류, 그 밖에 삭제됐으면 410,
   * 다른 요청이 아직 복사 중(또는 되돌려 UPLOADING)이면 409 FILE_NOT_READY → 잠시 뒤 다시 부른다
   */
  private async settled(
    actor: FileActor,
    fileId: string,
  ): Promise<FileResponse> {
    const row = await this.find(fileId, ownedBy(actor));
    if (!row) throw fileNotFound();
    if (row.file.rejectReason) throw rejection(row.file.rejectReason);
    if (row.file.deletedAt) throw fileDeleted();
    if (row.file.status === 'UPLOADING' || !row.file.storageKey)
      throw fileNotReady();
    return toResponse(row.file, row.job);
  }

  /** scope: 조회 범위 조건 (visibleTo·ownedBy) */
  private async find(fileId: string, scope: SQL | undefined) {
    const [row] = await this.db
      .select({ file: uploadedFiles, job: analysisJobs })
      .from(uploadedFiles)
      .leftJoin(
        analysisJobs,
        eq(analysisJobs.id, uploadedFiles.currentAnalysisJobId),
      )
      .where(and(eq(uploadedFiles.publicId, fileId), scope));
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

/** 다운로드 파일 이름: 원본 이름, 정리로 비었으면 fileId.확장자 (글자 방향 문자는 저장소의 attachmentDisposition이 뺀다) */
function downloadName(file: UploadedFile): string {
  return file.originalName ?? `${file.publicId}.${file.format.toLowerCase()}`;
}

/** 미리보기 메시 이름: 원본 이름의 확장자만 .stl로 (OBJ로 올려도 내용은 STL). 이름을 비웠으면 fileId-preview.stl */
function previewName(file: UploadedFile): string {
  if (!file.originalName) return `${file.publicId}-preview.stl`;
  return `${file.originalName.replace(/\.[^.]*$/, '')}.stl`;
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
