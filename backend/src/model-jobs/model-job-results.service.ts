import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import {
  AccessTokenAuthenticator,
  lockActor,
  type AuthUser,
} from '../auth/auth.guard';
import { publicId } from '../auth/auth-crypto';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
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
import { DEMO_RESULT_UPLOAD_PREFIX } from './master-mode/master-mode';
import { MasterModeService } from './master-mode/master-mode.service';
import { storedGpuFileKey, storedResultFile } from './model-job-stored-result';
import {
  hasForbiddenFileNameChar,
  modelJobAcceptSchema,
  RESULT_STEM_MAX,
  type ModelJobAccepted,
  type ModelJobPreviewUrls,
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

/** 저장된 결과에서 역할의 파일. 없거나 형식이 틀리면 결과를 쓸 수 없다(410) */
function resultFile(job: ModelJob, role: 'PRINT' | 'PREVIEW') {
  const file = storedResultFile(job, role);
  if (!file) fail(HttpStatus.GONE, 'MODEL_JOB_RESULT_GONE');
  return file;
}

const gpuFileKey = storedGpuFileKey;

const EDITED = '_수정';
const EDITED_TAIL = /_수정$/;
/** 파일 이름에서 확장자를 뗀다 (1~5자 확장자만) */
const stemOf = (name: string) => name.replace(/\.[A-Za-z0-9]{1,5}$/, '');
/** 서버가 정한 이름에 섞인 쓸 수 없는 글자를 _로 바꾸고 max자로 자른다. 비면 null */
function cleanStem(value: string, max = RESULT_STEM_MAX): string | null {
  const stem = [...value]
    .map((c) => (hasForbiddenFileNameChar(c) ? '_' : c))
    .join('')
    .trim()
    .slice(0, max)
    .trim();
  return stem || null;
}
/** 저장된 계획의 생성 대상 이름 (영어, plan.generative.subject). 없으면 null */
function subjectOf(plan: Record<string, unknown>): string | null {
  const generative = plan.generative;
  if (typeof generative !== 'object' || generative === null) return null;
  const subject = (generative as Record<string, unknown>).subject;
  return typeof subject === 'string' ? subject : null;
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
    private readonly demo: MasterModeService,
  ) {}

  /**
   * POST /model-jobs/{jobId}/accept: `result.stl`을 새 불변 키로 복사해 본인 MODEL 파일(단위 MM)로 등록하고
   * 업로드 완료와 같은 형상 분석을 건다. 작업 행을 잠가 동시에 눌러도 한 번만 등록하고, 다시 부르면 같은 fileId.
   * 등록한 파일을 고객이 지웠으면 새로 등록한다(그 작업을 다시 견적에 쓸 수 있게)
   */
  async accept(
    request: Request,
    jobId: string,
    body: unknown,
  ): Promise<ModelJobAccepted> {
    const actor = await this.customer(request);
    return this.db.transaction(async (tx) => {
      // 쓰기 트랜잭션의 첫 단계(docs/api.md 0장 동시성): 요청자 행을 공유 잠금해 비활성·탈퇴면 401.
      // 복사(최대 100MiB) 중 탈퇴가 끼어들면 탈퇴는 이 커밋을 기다렸다가 새 파일까지 지운다
      await lockActor(tx, actor);
      const job = await this.owned(tx, actor, jobId, true);
      // 소유(404) 다음에 본문(400)을 본다 (docs/api.md 0장 처리 순서). 본문 없이 보내도 된다
      const command = parseBody(modelJobAcceptSchema, body ?? {});
      // 이미 등록했으면 이름도 그대로 둔다 (다시 불러도 같은 fileId)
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
          originalName: await this.resultName(tx, job, command.fileName),
          // 서명 PUT을 거치지 않으므로 출처(작업 결과 키)를 남긴다. 업로드 완료 때만 지우는 키라 지워지지 않는다.
          // 시연 결과는 표시를 붙여 견적이 모델에서 나온 운영자 확인 사유를 빼게 한다
          uploadKey: job.demo
            ? `${DEMO_RESULT_UPLOAD_PREFIX}${print.key}`
            : print.key,
          storageKey,
          sizeBytes: print.sizeBytes,
          // CPU 단계가 mm로 만든 결과다(계약 7.1). 생성 모델 좌표를 mm로 간주하는 경계는 CPU 단계가 맡는다
          unit: 'MM',
          status: 'UPLOADED',
        })
        .returning();
      if (!file) throw new Error('결과 파일 등록 실패');
      // 시연 결과는 관리자가 올릴 때 돌려 둔 형상 분석을 그대로 붙인다(제작 조건에서 기다리지 않게)
      const attached =
        job.demo && (await this.demo.attachAnalysis(tx, file.id, job));
      if (!attached)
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

  /**
   * 등록할 결과 파일 이름 (S15P31D110-289). 02 파일 칩·05 견적서에 작업 번호 대신 고객이 알아볼 이름이 보이게 한다.
   * 요청 이름 → 원본을 고친 결과면 "{원본 이름}_수정" → 생성 계획의 대상 이름(subject) → 작업 번호 순서
   */
  private async resultName(
    tx: Tx,
    job: ModelJob,
    requested: string | undefined,
  ): Promise<string> {
    const stem =
      // 요청 이름은 스키마가 .stl을 떼고 검사까지 마쳤다
      requested ??
      (await this.editedStem(tx, job)) ??
      cleanStem(subjectOf(job.plan) ?? '') ??
      job.publicId;
    return `${stem}.stl`;
  }

  /** 원본 파일(또는 원본 작업의 등록 파일) 이름 + "_수정". 이미 붙어 있으면 다시 붙이지 않는다 */
  private async editedStem(tx: Tx, job: ModelJob): Promise<string | null> {
    let name: string | null = null;
    if (job.sourceFileId) {
      const [source] = await tx
        .select({ name: uploadedFiles.originalName })
        .from(uploadedFiles)
        .where(eq(uploadedFiles.id, job.sourceFileId));
      name = source?.name ?? null;
    } else if (job.sourceJobId) {
      const [source] = await tx
        .select({ name: uploadedFiles.originalName })
        .from(modelJobs)
        .innerJoin(uploadedFiles, eq(uploadedFiles.id, modelJobs.resultFileId))
        .where(eq(modelJobs.id, job.sourceJobId));
      name = source?.name ?? null;
    }
    if (!name) return null;
    // _수정을 먼저 떼고 자른 뒤 붙인다. 자르고 나서 보면 긴 이름이 "…_수_수정"이 된다
    const stem = cleanStem(
      stemOf(name).trim().replace(EDITED_TAIL, ''),
      RESULT_STEM_MAX - EDITED.length,
    );
    return stem && `${stem}${EDITED}`;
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
