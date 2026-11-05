import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import {
  AccessTokenAuthenticator,
  lockActor,
  type AuthUser,
} from '../auth/auth.guard';
import { publicId } from '../auth/auth-crypto';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { modelJobs, uploadedFiles } from '../db/schema';
import { enqueueAnalysis } from '../files/analysis-request';
import {
  CONTENT_TYPES,
  newObjectKey,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
  StorageUnavailableError,
} from '../storage/object-storage';
import { notifyModelJob } from './model-job-events';
import type {
  ModelJobAccepted,
  ModelJobPreviewUrls,
} from './model-jobs.schema';

type ModelJob = typeof modelJobs.$inferSelect;

const MESSAGES: Record<string, string> = {
  FORBIDDEN: '고객만 3D 작업을 요청할 수 있습니다',
  NOT_FOUND: '작업 또는 파일을 찾을 수 없습니다',
  MODEL_JOB_NOT_SUCCEEDED: '아직 다 만들지 않았거나 실패한 작업입니다',
  MODEL_JOB_RESULT_GONE:
    '결과 파일을 찾을 수 없습니다. 같은 문장으로 다시 만들어 주세요',
};
function fail(
  status: HttpStatus,
  code: string,
  details: Record<string, unknown> = {},
): never {
  throw new ApiError(status, code, MESSAGES[code] ?? code, details);
}

/**
 * CPU 워커가 저장한 결과 파일 (계약 7.1, `nl3d_worker/execution.py`). 저장소 키가 있어 고객 응답에는 쓰지 않는다
 * (공개 형식은 model-jobs.schema의 modelJobResultSchema)
 */
const storedResultSchema = z.object({
  files: z.array(
    z.object({
      name: z.string(),
      role: z.string(),
      key: z.string().min(1),
      sizeBytes: z.int().positive(),
    }),
  ),
});
/** GPU 단계 결과 (gpu-jobs.service complete). 생성·형태 편집만 있다 */
const storedGpuOutputSchema = z.object({
  files: z.record(
    z.string(),
    z.object({ key: z.string().min(1), sizeBytes: z.int() }),
  ),
});

/** 저장된 결과에서 역할의 파일. 없거나 형식이 틀리면 결과를 쓸 수 없다(410) */
function resultFile(job: ModelJob, role: 'PRINT' | 'PREVIEW') {
  const parsed = storedResultSchema.safeParse(job.result);
  const file = parsed.success
    ? parsed.data.files.find((entry) => entry.role === role)
    : undefined;
  if (!file) fail(HttpStatus.GONE, 'MODEL_JOB_RESULT_GONE');
  return file;
}

function gpuFileKey(job: ModelJob, name: 'baked.glb' | 'concept.png') {
  const parsed = storedGpuOutputSchema.safeParse(job.gpuOutput);
  return parsed.success ? (parsed.data.files[name]?.key ?? null) : null;
}

/**
 * 다 만든 결과의 등록·미리보기 (S15P31D110-175, 계약 8장). 등록은 고객이 '이 모양으로 진행'할 때만 한다(C4):
 * 버린 결과까지 파일로 만들고 형상 분석하지 않기 위해서다
 */
@Injectable()
export class ModelJobResultsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly accessToken: AccessTokenAuthenticator,
    private readonly storage: ObjectStorage,
  ) {}

  /**
   * POST /model-jobs/{jobId}/accept: `result.stl`을 새 불변 키로 복사해 본인 MODEL 파일(단위 MM)로 등록하고
   * 업로드 완료와 같은 형상 분석을 건다. 작업 행을 잠가 동시에 눌러도 한 번만 등록하고, 다시 부르면 같은 fileId.
   * 등록한 파일을 고객이 지웠으면 새로 등록한다(그 작업을 다시 견적에 쓸 수 있게)
   */
  async accept(request: Request, jobId: string): Promise<ModelJobAccepted> {
    const actor = await this.customer(request);
    return this.db.transaction(async (tx) => {
      // 쓰기 트랜잭션의 첫 단계(docs/api.md 0장 동시성): 요청자 행을 공유 잠금해 비활성·탈퇴면 401.
      // 복사(최대 100MiB) 중 탈퇴가 끼어들면 탈퇴는 이 커밋을 기다렸다가 새 파일까지 지운다
      await lockActor(tx, actor);
      const job = await this.owned(tx, actor, jobId, true);
      const kept = await this.keptFile(tx, job.resultFileId);
      if (kept) return { fileId: kept };
      if (job.status !== 'SUCCEEDED')
        fail(HttpStatus.CONFLICT, 'MODEL_JOB_NOT_SUCCEEDED', {
          status: job.status,
        });
      const print = resultFile(job, 'PRINT');
      // 결과 객체를 가리키지 않고 복사한다: 고객이 파일을 지우면 원본 삭제(file-purge)가 storageKey를 지우므로
      // 작업 결과(다시 고치기·미리보기의 바탕)가 함께 사라지지 않게 한다
      const storageKey = newObjectKey('files', 'STL');
      if (!(await this.storage.copy(print.key, storageKey)))
        fail(HttpStatus.GONE, 'MODEL_JOB_RESULT_GONE');
      const copy = await this.storage.head(storageKey);
      // 복사본이 없거나 크기가 다르면 저장소 문제 → 롤백하고 다시 시도하게 한다 (남은 복사본은 고아 정리)
      if (copy?.sizeBytes !== print.sizeBytes)
        throw new StorageUnavailableError();
      const fileId = publicId('fil');
      const [file] = await tx
        .insert(uploadedFiles)
        .values({
          id: uuidv7(),
          publicId: fileId,
          ownerId: actor.id,
          kind: 'MODEL',
          format: 'STL',
          originalName: `${job.publicId}.stl`,
          // 서명 PUT을 거치지 않으므로 출처(작업 결과 키)를 남긴다. 업로드 완료 때만 지우는 키라 지워지지 않는다
          uploadKey: print.key,
          storageKey,
          sizeBytes: print.sizeBytes,
          // CPU 단계가 mm로 만든 결과다(계약 7.1). 생성 모델 좌표를 mm로 간주하는 경계는 CPU 단계가 맡는다
          unit: 'MM',
          status: 'UPLOADED',
        })
        .returning();
      if (!file) throw new Error('결과 파일 등록 실패');
      await enqueueAnalysis(
        tx,
        { id: file.id, storageKey, unit: 'MM' },
        'UPLOAD',
      );
      await tx
        .update(modelJobs)
        .set({ resultFileId: file.id, updatedAt: sql`statement_timestamp()` })
        .where(eq(modelJobs.id, job.id));
      await notifyModelJob(tx, job.publicId);
      return { fileId };
    });
  }

  /**
   * GET /model-jobs/{jobId}/preview-url: 출력될 모습(preview.glb), AI가 이해한 모습(baked.glb), 그림(concept.png)의
   * 5분짜리 서명 GET URL. 다 만든 작업만. 정밀 편집은 GPU 단계가 없어 뒤의 둘이 null이다
   */
  async previewUrls(
    request: Request,
    jobId: string,
  ): Promise<ModelJobPreviewUrls> {
    const actor = await this.customer(request);
    const job = await this.owned(this.db, actor, jobId);
    if (job.status !== 'SUCCEEDED')
      fail(HttpStatus.CONFLICT, 'MODEL_JOB_NOT_SUCCEEDED', {
        status: job.status,
      });
    const preview = resultFile(job, 'PREVIEW');
    const baked = gpuFileKey(job, 'baked.glb');
    const concept = gpuFileKey(job, 'concept.png');
    const expiresAt = new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000);
    const sign = (key: string, contentType: string, name: string) =>
      this.storage.presignGet(key, {
        contentType,
        fileName: `${job.publicId}-${name}`,
      });
    return {
      previewGlbUrl: await sign(
        preview.key,
        'model/gltf-binary',
        'preview.glb',
      ),
      bakedGlbUrl: baked
        ? await sign(baked, 'model/gltf-binary', 'baked.glb')
        : null,
      conceptImageUrl: concept
        ? await sign(concept, CONTENT_TYPES.PNG, 'concept.png')
        : null,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private async customer(request: Request): Promise<AuthUser> {
    const actor = await this.accessToken.authenticate(request);
    if (actor.role !== 'CUSTOMER') fail(HttpStatus.FORBIDDEN, 'FORBIDDEN');
    return actor;
  }

  /** 본인 작업만. 남의 작업과 없는 작업은 같은 404 */
  private async owned(
    db: Db | Tx,
    actor: AuthUser,
    jobId: string,
    lock = false,
  ): Promise<ModelJob> {
    const query = db
      .select()
      .from(modelJobs)
      .where(
        and(eq(modelJobs.publicId, jobId), eq(modelJobs.customerId, actor.id)),
      );
    const [job] = lock ? await query.for('update') : await query;
    if (!job) fail(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    return job;
  }

  /** 이미 등록했고 지우지 않은 결과 파일의 공개 번호 */
  private async keptFile(tx: Tx, fileId: string | null) {
    if (!fileId) return null;
    const [file] = await tx
      .select({
        publicId: uploadedFiles.publicId,
        deletedAt: uploadedFiles.deletedAt,
      })
      .from(uploadedFiles)
      .where(eq(uploadedFiles.id, fileId));
    return file && !file.deletedAt ? file.publicId : null;
  }
}
