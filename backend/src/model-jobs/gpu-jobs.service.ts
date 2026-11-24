import { randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { modelJobs, outboxEvents, uploadedFiles } from '../db/schema';
import {
  CONTENT_TYPES,
  ObjectStorage,
  SIGNED_URL_TTL_SECONDS,
} from '../storage/object-storage';
import {
  GPU_OUTPUT_FILES,
  gpuClaimSchema,
  gpuCompleteSchema,
  gpuFailSchema,
  gpuHeartbeatSchema,
  gpuTransferUrlsSchema,
  type GpuClaimResponse,
  type GpuJobStatusResponse,
  type GpuOutputName,
  type GpuTransferUrlsResponse,
} from './gpu-jobs.schema';
import { notifyModelJob } from './model-job-events';
import { storedResultFile } from './model-job-stored-result';
import { generativeSchema } from './model-jobs.schema';
import { MODEL_JOB_CPU_REQUESTED } from './model-jobs.service';

type ModelJob = typeof modelJobs.$inferSelect;

/** 점유 기한과 단계별 최대 실행 횟수 (계약 6.1 하트비트 표). 워커는 20초마다 하트비트를 보낸다 */
export const GPU_LEASE_SECONDS = 90;
export const MAX_STAGE_ATTEMPTS = 3;
/** 지금 올라온 모델과 다른 종류 작업이 이보다 오래 기다렸으면 먼저 준다 (같은 종류 우선이 굶기지 않게) */
const PREFERENCE_WAIT_SECONDS = 60;
const PREFERRED_KIND = { TRELLIS: 'GENERATE', ALCHEMY: 'SHAPE_EDIT' } as const;

const MESSAGES: Record<string, string> = {
  NOT_FOUND: '작업을 찾을 수 없습니다',
  ATTEMPT_STALE: '이 실행은 더 이상 작업을 점유하지 않습니다',
  FILE_DELETED: '원본 파일이 삭제되었습니다',
  MODEL_JOB_RESULT_GONE: '원본 작업의 결과 파일을 찾을 수 없습니다',
  GPU_OUTPUT_MISSING: '올린 결과 파일을 찾을 수 없습니다',
};
function fail(
  status: HttpStatus,
  code: string,
  details: Record<string, unknown> = {},
): never {
  throw new ApiError(status, code, MESSAGES[code] ?? code, details);
}

/** 고객에게 보일 최종 실패 (계약 7.2). 워커가 보낸 원문은 `detail`에만 남긴다 */
const FINAL_FAILURES = {
  GENERATION_FAILED: {
    code: 'GENERATION_FAILED',
    message: '3D 모델을 만들지 못했어요. 문장을 바꾸거나 다시 시도해 주세요.',
    retryable: true,
  },
  SOURCE_UNREADABLE: {
    code: 'SOURCE_UNREADABLE',
    message: '원본 파일을 읽지 못했어요. 다른 파일로 다시 시도해 주세요.',
    retryable: false,
  },
} as const;

export const gpuOutputKey = (
  jobId: string,
  attemptId: string,
  name: GpuOutputName,
) => `model-jobs/${jobId}/${attemptId}/${name}`;

const statusOf = (job: ModelJob): GpuJobStatusResponse => ({
  jobId: job.publicId,
  status: job.status,
});

/**
 * GPU 워커 내부 API (계약 6.1·6.3). 상태의 기준은 DB 하나다. 점유할 때마다 새 `attemptId`를 주고,
 * 하트비트·결과·실패는 그 값이 지금 DB 값과 같을 때만 받는다(늦게 온 옛 실행의 보고를 막는 펜싱 토큰)
 */
@Injectable()
export class GpuJobsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
  ) {}

  /** 가장 오래 기다린 작업 하나를 점유한다. 없으면 null(204) */
  async claim(body: unknown): Promise<GpuClaimResponse | null> {
    const command = parseBody(gpuClaimSchema, body);
    const preferred = command.loaded ? PREFERRED_KIND[command.loaded] : null;
    const priority = preferred
      ? sql`CASE WHEN ${modelJobs.kind} = ${preferred}
                   OR ${modelJobs.createdAt} <= statement_timestamp() - make_interval(secs => ${PREFERENCE_WAIT_SECONDS})
                 THEN 0 ELSE 1 END`
      : null;
    return this.db.transaction(async (tx) => {
      const [next] = await tx
        .select({ id: modelJobs.id })
        .from(modelJobs)
        .where(
          and(
            eq(modelJobs.status, 'WAITING_GPU'),
            gt(modelJobs.jobDeadlineAt, sql`statement_timestamp()`),
          ),
        )
        .orderBy(...(priority ? [priority] : []), asc(modelJobs.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!next) return null;
      const [job] = await tx
        .update(modelJobs)
        .set({
          status: 'GPU_RUNNING',
          stage: null,
          attemptId: uuidv7(),
          attempts: sql`${modelJobs.attempts} + 1`,
          startedAt: sql`COALESCE(${modelJobs.startedAt}, statement_timestamp())`,
          leaseUntil: sql`statement_timestamp() + make_interval(secs => ${GPU_LEASE_SECONDS})`,
          updatedAt: sql`statement_timestamp()`,
        })
        .where(eq(modelJobs.id, next.id))
        .returning();
      if (!job?.attemptId) throw new Error('GPU 작업 점유 저장 실패');
      await notifyModelJob(tx, job.publicId);
      // 원본: 올린 파일이면 그 형식·단위, 다 만든 작업이면 그 result.stl(STL·mm, 178)
      const source = job.sourceFileId
        ? await this.sourceFile(tx, job.sourceFileId)
        : null;
      const fromJob = job.sourceJobId !== null;
      const generative = generativeSchema.parse(
        (job.plan as { generative: unknown }).generative,
      );
      return {
        jobId: job.publicId,
        attemptId: job.attemptId,
        leaseSeconds: GPU_LEASE_SECONDS,
        kind: job.kind,
        generative,
        seed: randomInt(0, 2 ** 31 - 1),
        source: fromJob
          ? { format: 'STL' as const, unit: 'MM' as const }
          : source && {
              format:
                source.format === 'OBJ' ? ('OBJ' as const) : ('STL' as const),
              unit: source.unit,
            },
      };
    });
  }

  /** 원본 GET과 결과 PUT 서명 URL (5분). 만료되면 다시 부른다 */
  async transferUrls(
    jobId: string,
    body: unknown,
  ): Promise<GpuTransferUrlsResponse> {
    const command = parseBody(gpuTransferUrlsSchema, body);
    const job = await this.current(this.db, jobId, command.attemptId);
    let sourceGetUrl: string | null = null;
    if (job.sourceFileId) {
      const source = await this.sourceFile(this.db, job.sourceFileId);
      if (source.deletedAt || !source.storageKey)
        fail(HttpStatus.GONE, 'FILE_DELETED');
      sourceGetUrl = await this.storage.presignGet(source.storageKey, {
        contentType: CONTENT_TYPES[source.format],
        fileName:
          source.originalName ?? `source.${source.format.toLowerCase()}`,
      });
    } else if (job.sourceJobId) {
      const print = await this.sourceJobPrint(this.db, job.sourceJobId);
      sourceGetUrl = await this.storage.presignGet(print.key, {
        contentType: CONTENT_TYPES.STL,
        fileName: 'source.stl',
      });
    }
    const names = new Set<GpuOutputName>();
    const uploads: GpuTransferUrlsResponse['uploads'] = [];
    for (const [index, { name, sizeBytes }] of command.upload.entries()) {
      const { contentType, maxBytes } = GPU_OUTPUT_FILES[name];
      let field: { path: string; reason: string } | null = null;
      if (names.has(name))
        field = {
          path: `upload.${index}.name`,
          reason: `${name}이(가) 두 번 있음`,
        };
      else if (sizeBytes > maxBytes)
        field = {
          path: `upload.${index}.sizeBytes`,
          reason: `${maxBytes} 이하`,
        };
      if (field)
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          '올릴 파일이 겹치거나 너무 큽니다',
          { fields: [field] },
        );
      names.add(name);
      const url = await this.storage.presignPut(
        gpuOutputKey(job.publicId, command.attemptId, name),
        { contentType, sizeBytes },
      );
      uploads.push({ name, url, contentType });
    }
    return {
      sourceGetUrl,
      uploads,
      expiresAt: new Date(
        Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
      ).toISOString(),
    };
  }

  /** 점유 기한을 늘린다. 고객이 취소했으면 `canceled`로 알린다 */
  async heartbeat(
    jobId: string,
    body: unknown,
  ): Promise<{ leaseUntil: string | null; canceled: boolean }> {
    const command = parseBody(gpuHeartbeatSchema, body);
    return this.db.transaction(async (tx) => {
      const job = await this.locked(tx, jobId);
      if (job.status === 'CANCELED')
        return { leaseUntil: null, canceled: true };
      this.assertCurrent(job, command.attemptId);
      const [extended] = await tx
        .update(modelJobs)
        .set({
          leaseUntil: sql`statement_timestamp() + make_interval(secs => ${GPU_LEASE_SECONDS})`,
          ...(command.stage ? { stage: command.stage } : {}),
          updatedAt: sql`statement_timestamp()`,
        })
        .where(eq(modelJobs.id, job.id))
        .returning({ leaseUntil: modelJobs.leaseUntil });
      // 진행 문구가 바뀔 때만 화면에 알린다 (20초마다 오는 하트비트를 모두 보내지 않음)
      if (command.stage && command.stage !== job.stage)
        await notifyModelJob(tx, job.publicId);
      return {
        leaseUntil: extended?.leaseUntil?.toISOString() ?? null,
        canceled: false,
      };
    });
  }

  /**
   * 결과 보고. 두 파일이 저장소에 있는지 확인하고 CPU 단계로 넘긴다(outbox, 계약 6.1).
   * 응답을 못 받아 같은 attemptId로 다시 보내면 처음 결과를 그대로 돌려준다
   */
  async complete(jobId: string, body: unknown): Promise<GpuJobStatusResponse> {
    const command = parseBody(gpuCompleteSchema, body);
    const before = await this.locked(this.db, jobId, false);
    if (gpuOutputAttempt(before) === command.attemptId) return statusOf(before);
    this.assertCurrent(before, command.attemptId);
    if (before.kind === 'SHAPE_EDIT' && command.mmPerUnit === undefined)
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        '형태 편집은 원본 배율(mmPerUnit)이 필요합니다',
        { fields: [{ path: 'mmPerUnit' }] },
      );
    // 저장소 확인은 잠금 밖에서 한다 (HEAD 최대 5초)
    const files: Record<string, { key: string; sizeBytes: number }> = {};
    const missing: string[] = [];
    for (const name of Object.keys(GPU_OUTPUT_FILES) as GpuOutputName[]) {
      const key = gpuOutputKey(before.publicId, command.attemptId, name);
      const head = await this.storage.head(key);
      if (head && head.sizeBytes > 0)
        files[name] = { key, sizeBytes: head.sizeBytes };
      else missing.push(name);
    }
    if (missing.length)
      fail(HttpStatus.CONFLICT, 'GPU_OUTPUT_MISSING', { missing });
    return this.db.transaction(async (tx) => {
      const job = await this.locked(tx, jobId);
      if (gpuOutputAttempt(job) === command.attemptId) return statusOf(job);
      this.assertCurrent(job, command.attemptId);
      const [done] = await tx
        .update(modelJobs)
        .set({
          status: 'WAITING_CPU',
          stage: null,
          attemptId: null,
          attempts: 0,
          leaseUntil: null,
          gpuOutput: {
            attemptId: command.attemptId,
            seed: command.seed,
            ...(command.mmPerUnit === undefined
              ? {}
              : { mmPerUnit: command.mmPerUnit }),
            files,
            timingSeconds: command.timingSeconds ?? {},
          },
          updatedAt: sql`statement_timestamp()`,
        })
        .where(eq(modelJobs.id, job.id))
        .returning();
      if (!done) throw new Error('GPU 결과 저장 실패');
      await tx.insert(outboxEvents).values({
        id: uuidv7(),
        eventType: MODEL_JOB_CPU_REQUESTED,
        aggregateId: done.id,
        payload: { jobPublicId: done.publicId },
      });
      await notifyModelJob(tx, done.publicId);
      return statusOf(done);
    });
  }

  /** 실패 보고. 일시적 실패는 시도가 남은 동안 다시 대기열로, 아니면 작업을 실패로 끝낸다 */
  async fail(jobId: string, body: unknown): Promise<GpuJobStatusResponse> {
    const command = parseBody(gpuFailSchema, body);
    return this.db.transaction(async (tx) => {
      const job = await this.locked(tx, jobId);
      const reported = (job.failure as { attemptId?: unknown } | null)
        ?.attemptId;
      if (reported === command.attemptId) return statusOf(job);
      this.assertCurrent(job, command.attemptId);
      const requeue =
        command.transient &&
        command.code !== 'SOURCE_UNREADABLE' &&
        job.attempts < MAX_STAGE_ATTEMPTS;
      const final =
        command.code === 'SOURCE_UNREADABLE'
          ? FINAL_FAILURES.SOURCE_UNREADABLE
          : FINAL_FAILURES.GENERATION_FAILED;
      const [updated] = await tx
        .update(modelJobs)
        .set(
          requeue
            ? {
                status: 'WAITING_GPU',
                stage: null,
                attemptId: null,
                leaseUntil: null,
                updatedAt: sql`statement_timestamp()`,
              }
            : {
                status: 'FAILED',
                stage: null,
                attemptId: null,
                leaseUntil: null,
                failure: {
                  ...final,
                  attemptId: command.attemptId,
                  detail: `${command.code}: ${command.message}`,
                },
                updatedAt: sql`statement_timestamp()`,
                finishedAt: sql`statement_timestamp()`,
              },
        )
        .where(eq(modelJobs.id, job.id))
        .returning();
      if (!updated) throw new Error('GPU 실패 저장 실패');
      await notifyModelJob(tx, updated.publicId);
      return statusOf(updated);
    });
  }

  private async locked(db: Db | Tx, jobId: string, lock = true) {
    const query = db
      .select()
      .from(modelJobs)
      .where(eq(modelJobs.publicId, jobId));
    const [job] = lock ? await query.for('update') : await query;
    if (!job) fail(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    return job;
  }

  private assertCurrent(job: ModelJob, attemptId: string): void {
    if (job.status !== 'GPU_RUNNING' || job.attemptId !== attemptId)
      fail(HttpStatus.CONFLICT, 'ATTEMPT_STALE', { status: job.status });
  }

  private async current(db: Db | Tx, jobId: string, attemptId: string) {
    const job = await this.locked(db, jobId, false);
    this.assertCurrent(job, attemptId);
    return job;
  }

  /** 원본 작업의 출력 파일(result.stl). 접수 때 확인했으므로 없으면 410(결과가 지워진 경우) */
  private async sourceJobPrint(db: Db | Tx, sourceJobId: string) {
    const [source] = await db
      .select({ result: modelJobs.result })
      .from(modelJobs)
      .where(eq(modelJobs.id, sourceJobId));
    const print = source ? storedResultFile(source, 'PRINT') : null;
    if (!print) fail(HttpStatus.GONE, 'MODEL_JOB_RESULT_GONE');
    return print;
  }

  private async sourceFile(db: Db | Tx, fileId: string) {
    const [file] = await db
      .select()
      .from(uploadedFiles)
      .where(eq(uploadedFiles.id, fileId));
    if (!file) throw new Error('작업의 원본 파일 행이 없습니다');
    return file;
  }
}

function gpuOutputAttempt(job: ModelJob): unknown {
  return (job.gpuOutput as { attemptId?: unknown } | null)?.attemptId;
}
