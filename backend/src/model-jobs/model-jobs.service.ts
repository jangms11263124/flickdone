import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import {
  AccessTokenAuthenticator,
  assertActiveActor,
  type AuthUser,
} from '../auth/auth.guard';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import {
  IdempotencyService,
  type IdempotentResponse,
  type Tx,
} from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { PgListener } from '../db/pg-listener';
import { modelJobs, outboxEvents, uploadedFiles, users } from '../db/schema';
import {
  failureDetailsSchema,
  modelJobCreateSchema,
  modelJobFailureSchema,
  modelJobKindOf,
  modelJobResultSchema,
  type ModelJobCreate,
  type ModelJobFailureDetails,
  type ModelJobResponse,
} from './model-jobs.schema';
import { modelJobEventStream, notifyModelJob } from './model-job-events';
import { isInterpretationOf } from './interpretation-id';
import { storedResultFile } from './model-job-stored-result';
import { DEMO_PROMPT_EN } from './master-mode/master-mode';
import { MasterModeService } from './master-mode/master-mode.service';

type ModelJob = typeof modelJobs.$inferSelect;

/** 표준 레진 최소 벽 두께. 재질을 골랐으면 그 재질 값을 보낸다 (계약 4장 output) */
export const DEFAULT_MIN_WALL_MM = 0.6;
/** 정밀 편집만인 작업을 CPU 단계로 깨우는 outbox 이벤트. 발행기는 212 워커 연결에서 붙인다 */
export const MODEL_JOB_CPU_REQUESTED = 'MODEL_JOB_CPU_REQUESTED';
/** 남용 방지 잠정값 (계약 C4): 고객당 진행 중 1건(부분 unique)과 시간당 접수 수 */
export const MODEL_JOB_HOURLY_LIMIT = 10;
/**
 * GPU 대기열 상한 (계약 C4, MR !134). GPU는 1건씩 약 1.5~3분이라 10건이면 30분 마감에 닿는다.
 * 넘으면 GPU를 쓰기도 전에 TIMEOUT이 되므로 접수 때 거절한다. 동시 접수로 한두 건 넘을 수 있다(대략적인 상한)
 */
export const MODEL_JOB_GPU_QUEUE_LIMIT = 10;
const FINISHED = ['SUCCEEDED', 'FAILED', 'CANCELED'] as const;

const MESSAGES: Record<string, string> = {
  FORBIDDEN: '고객만 3D 작업을 요청할 수 있습니다',
  NOT_FOUND: '작업 또는 파일을 찾을 수 없습니다',
  FILE_DELETED: '원본 파일이 삭제되었습니다',
  FILE_INVALID: '편집에 쓸 수 없는 파일입니다',
  MODEL_JOB_IN_PROGRESS:
    '진행 중인 3D 작업이 있어요. 끝나거나 취소한 뒤 다시 요청해 주세요',
  MODEL_JOB_FINISHED: '이미 끝난 작업입니다',
  MODEL_JOB_NOT_SUCCEEDED:
    '고칠 원본 작업을 아직 다 만들지 않았거나 실패했습니다',
  MODEL_JOB_RESULT_GONE:
    '원본 작업의 결과 파일을 찾을 수 없습니다. 다시 만든 뒤 고쳐 주세요',
  RATE_LIMITED: '대기 중인 3D 작업이 많아요. 잠시 뒤 다시 요청해 주세요',
};
function fail(
  status: HttpStatus,
  code: string,
  details: Record<string, unknown> = {},
): never {
  throw new ApiError(status, code, MESSAGES[code] ?? code, details);
}

/** 고객당 진행 중 작업 1개 부분 unique에 걸림 (먼저 확인하지만 동시 요청의 마지막 방어) */
function isActiveJobConflict(error: unknown): boolean {
  for (
    let depth = 0;
    depth < 5 && error && typeof error === 'object';
    depth++
  ) {
    const cause = error as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      cause.code === '23505' &&
      cause.constraint === 'model_jobs_active_customer_uq'
    )
      return true;
    error = cause.cause;
  }
  return false;
}

/** 받은 해석과 다른 계획 (S15P31D110-258). 화면은 처음 입력으로 돌아가 다시 해석하게 한다 */
function interpretationMismatch() {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '요청 형식이 올바르지 않습니다',
    {
      fields: [
        {
          path: 'interpretationId',
          reason: '해석 결과와 다른 계획입니다. 문장을 다시 해석해 주세요',
        },
      ],
    },
  );
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/**
 * 저장된 결과에서 고객에게 보일 항목만 고른다. 파일의 저장소 키·로컬 경로, 정리 보고서,
 * 단계별 내부 기록은 내보내지 않는다 (174 완료 조건: 내부 경로 비노출)
 */
function publicResult(result: ModelJob['result']): ModelJobResponse['result'] {
  if (!result) return null;
  const parsed = modelJobResultSchema.safeParse(result);
  if (!parsed.success) return null;
  const { files, mesh, dfmPreview, warnings } = parsed.data;
  return {
    files: files.map(({ name, role, contentType, sizeBytes }) => ({
      name,
      role,
      contentType,
      sizeBytes,
    })),
    mesh,
    dfmPreview,
    warnings,
  };
}

function publicFailure(
  failure: ModelJob['failure'],
): ModelJobResponse['failure'] {
  const parsed = modelJobFailureSchema
    .omit({ details: true })
    .safeParse(failure);
  if (!parsed.success) return null;
  const { code, message, retryable } = parsed.data;
  return { code, message, retryable, details: publicDetails(failure?.details) };
}

/**
 * 워커가 쓴 상세에서 공개 키를 하나씩 고른다. 모양이 틀린 키(예: 경로·사유 쌍으로 쓴 fields)는 그 키만 버려,
 * 상세 때문에 실패 자체가 응답에서 사라지지 않게 한다. 그 밖의 키(dfmPreview 등)는 내보내지 않는다
 */
function publicDetails(details: unknown): ModelJobFailureDetails {
  const source = z.record(z.string(), z.unknown()).safeParse(details);
  if (!source.success) return {};
  const { shape } = failureDetailsSchema;
  const reason = shape.reason.safeParse(source.data.reason);
  const fields = shape.fields.safeParse(source.data.fields);
  const operationIndex = shape.operationIndex.safeParse(
    source.data.operationIndex,
  );
  return {
    ...(reason.success && reason.data && { reason: reason.data }),
    ...(fields.success && fields.data && { fields: fields.data }),
    ...(operationIndex.success &&
      operationIndex.data !== undefined && {
        operationIndex: operationIndex.data,
      }),
  };
}

/** 자연어 3D 작업 접수·조회·취소 (docs/api.md 14장). 긴 추론은 GPU·CPU 워커가 따로 처리한다 */
@Injectable()
export class ModelJobsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly accessToken: AccessTokenAuthenticator,
    private readonly idempotency: IdempotencyService,
    private readonly rateLimit: RateLimitService,
    private readonly listener: PgListener,
    private readonly keys: AuthKeys,
    private readonly demo: MasterModeService,
  ) {}

  private async customer(request: Request): Promise<AuthUser> {
    const actor = await this.accessToken.authenticate(request);
    if (actor.role !== 'CUSTOMER') fail(HttpStatus.FORBIDDEN, 'FORBIDDEN');
    return actor;
  }

  async create(request: Request, body: unknown): Promise<IdempotentResponse> {
    const actor = await this.customer(request);
    try {
      return await this.idempotency.execute(
        {
          scope: { type: 'USER', id: actor.id },
          key: request.get('Idempotency-Key'),
          required: false,
          method: request.method,
          path: request.path,
          body,
        },
        async (tx) => {
          const command = parseBody(modelJobCreateSchema, body);
          const job = await this.insert(tx, actor, command);
          return { status: 202, body: await this.view(tx, job) };
        },
      );
    } catch (error) {
      if (isActiveJobConflict(error))
        fail(HttpStatus.CONFLICT, 'MODEL_JOB_IN_PROGRESS');
      throw error;
    }
  }

  private async insert(
    tx: Tx,
    actor: AuthUser,
    command: ModelJobCreate,
  ): Promise<ModelJob> {
    const interpretationId = await this.checkedInterpretationId(
      tx,
      actor,
      command,
    );
    // 계정을 잠가 같은 고객의 동시 접수를 줄 세운다 (진행 중 1건 확인이 겹치지 않게)
    const [account] = await tx
      .select()
      .from(users)
      .where(eq(users.id, actor.id))
      .for('update');
    assertActiveActor(account, actor);
    const [active] = await tx
      .select({ id: modelJobs.id })
      .from(modelJobs)
      .where(
        and(
          eq(modelJobs.customerId, actor.id),
          sql`${modelJobs.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`,
        ),
      );
    if (active) fail(HttpStatus.CONFLICT, 'MODEL_JOB_IN_PROGRESS');
    // 시연 해석으로 받은 계획이면 시연 작업으로 만든다. 그 사이 시연 모드가 꺼졌으면 실제 GPU로 보내지 않고
    // 다시 해석하게 한다(해석과 맞지 않음과 같은 안내)
    if (command.plan.generative?.promptEn === DEMO_PROMPT_EN) {
      const ready = await this.demo.forCustomer(tx, actor.id);
      if (!ready) throw interpretationMismatch();
      return this.demo.insertJob(
        tx,
        actor,
        {
          ...command,
          minWallMm: command.output.minWallMm ?? DEFAULT_MIN_WALL_MM,
        },
        interpretationId,
        ready,
      );
    }
    if (command.plan.generative) {
      const [queue] = await tx
        .select({ count: count() })
        .from(modelJobs)
        .where(inArray(modelJobs.status, ['WAITING_GPU', 'GPU_RUNNING']));
      if ((queue?.count ?? 0) >= MODEL_JOB_GPU_QUEUE_LIMIT)
        fail(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', {
          reason: 'QUEUE_FULL',
          queued: queue?.count,
        });
    }
    const sourceFileId = command.sourceFileId
      ? await this.sourceFile(tx, actor, command.sourceFileId)
      : null;
    const sourceJobId = command.sourceJobId
      ? await this.sourceJob(tx, actor, command.sourceJobId)
      : null;
    // 시간당 접수 한도는 만들어지는 작업만 센다: 같은 트랜잭션이라 거절·롤백되면 센 것도 되돌리고,
    // 같은 Idempotency-Key 재요청은 이 콜백을 다시 돌지 않는다
    await this.rateLimit.consume(
      `model-job:${actor.id}`,
      MODEL_JOB_HOURLY_LIMIT,
      60 * 60,
      tx,
    );
    const kind = modelJobKindOf(command.plan);
    const status = command.plan.generative ? 'WAITING_GPU' : 'WAITING_CPU';
    const createdAt = sql`statement_timestamp()`;
    const [job] = await tx
      .insert(modelJobs)
      .values({
        id: uuidv7(),
        publicId: publicId('mjb'),
        customerId: actor.id,
        kind,
        sourceFileId,
        sourceJobId,
        interpretationId,
        plan: command.plan,
        output: {
          ...(command.output.maxDimensionMm === undefined
            ? {}
            : { maxDimensionMm: command.output.maxDimensionMm }),
          minWallMm: command.output.minWallMm ?? DEFAULT_MIN_WALL_MM,
        },
        status,
        createdAt,
        updatedAt: createdAt,
        jobDeadlineAt: sql`${createdAt} + interval '30 minutes'`,
      })
      .returning();
    if (!job) throw new Error('3D 작업 생성 실패');
    if (status === 'WAITING_CPU')
      await tx.insert(outboxEvents).values({
        id: uuidv7(),
        eventType: MODEL_JOB_CPU_REQUESTED,
        aggregateId: job.id,
        payload: { jobPublicId: job.publicId },
      });
    return job;
  }

  /**
   * 생성형 단계(promptEn)는 금지 내용 검사를 거친 해석 그대로만 받는다 (227 후속, S15P31D110-258).
   * 해석 ID가 없으면 같은 단계로 접수했던 내 작업의 해석 ID를 쓴다: 화면의 '다시 만들기'는 작업 계획만 다시 보낸다
   */
  private async checkedInterpretationId(
    tx: Tx,
    actor: AuthUser,
    command: ModelJobCreate,
  ): Promise<string | null> {
    const { generative } = command.plan;
    if (!generative) return command.interpretationId ?? null;
    let id = command.interpretationId ?? null;
    if (!id) {
      const [earlier] = await tx
        .select({ id: modelJobs.interpretationId })
        .from(modelJobs)
        .where(
          and(
            eq(modelJobs.customerId, actor.id),
            isNotNull(modelJobs.interpretationId),
            sql`${modelJobs.plan}->'generative' = ${JSON.stringify(generative)}::jsonb`,
          ),
        )
        .orderBy(desc(modelJobs.createdAt))
        .limit(1);
      id = earlier?.id ?? null;
    }
    if (id && isInterpretationOf(this.keys, id, actor.id, generative))
      return id;
    throw interpretationMismatch();
  }

  /** 편집 원본: 본인 MODEL 파일, 업로드 완료, 삭제 전 (주문의 파일 확인과 같은 기준) */
  private async sourceFile(
    tx: Tx,
    actor: AuthUser,
    filePublicId: string,
  ): Promise<string> {
    const [file] = await tx
      .select()
      .from(uploadedFiles)
      .where(eq(uploadedFiles.publicId, filePublicId))
      .for('share');
    if (file?.ownerId !== actor.id || file.kind !== 'MODEL')
      fail(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    if (file.deletedAt || !file.storageKey)
      fail(HttpStatus.GONE, 'FILE_DELETED');
    if (file.status !== 'UPLOADED')
      fail(HttpStatus.UNPROCESSABLE_ENTITY, 'FILE_INVALID');
    return file.id;
  }

  /**
   * 편집 원본으로 쓸 다 만든 내 작업 (178, 계약 8.2). 그 작업의 result.stl(mm)을 GPU·CPU 단계가 원본으로 받는다.
   * 남의 작업·없는 작업은 404, 다 만들지 않았으면 409, 저장된 결과에 출력 파일이 없으면 410
   */
  private async sourceJob(
    tx: Tx,
    actor: AuthUser,
    jobPublicId: string,
  ): Promise<string> {
    const [source] = await tx
      .select()
      .from(modelJobs)
      .where(
        and(
          eq(modelJobs.publicId, jobPublicId),
          eq(modelJobs.customerId, actor.id),
        ),
      )
      .for('share');
    if (!source) fail(HttpStatus.NOT_FOUND, 'NOT_FOUND');
    if (source.status !== 'SUCCEEDED')
      fail(HttpStatus.CONFLICT, 'MODEL_JOB_NOT_SUCCEEDED', {
        status: source.status,
      });
    if (!storedResultFile(source, 'PRINT'))
      fail(HttpStatus.GONE, 'MODEL_JOB_RESULT_GONE');
    return source.id;
  }

  async get(request: Request, jobId: string): Promise<ModelJobResponse> {
    const actor = await this.customer(request);
    const job = await this.owned(this.db, actor, jobId);
    return this.view(this.db, job);
  }

  /** 진행 중인 내 작업. 접수 응답을 놓친 화면이 작업 번호를 되찾는다(계약 6.3). 없으면 null(204) */
  async active(request: Request): Promise<ModelJobResponse | null> {
    const actor = await this.customer(request);
    const [job] = await this.db
      .select()
      .from(modelJobs)
      .where(
        and(
          eq(modelJobs.customerId, actor.id),
          sql`${modelJobs.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`,
        ),
      )
      .orderBy(desc(modelJobs.createdAt))
      .limit(1);
    return job ? this.view(this.db, job) : null;
  }

  /** 변경 신호 SSE (계약 8.1). 화면은 연결을 먼저 열고 조회하며, 신호를 받으면 다시 조회한다 */
  async events(request: Request, jobId: string) {
    const actor = await this.customer(request);
    await this.owned(this.db, actor, jobId);
    return modelJobEventStream(this.listener, jobId);
  }

  /** 끝나지 않은 작업만 취소한다. 실행 중인 워커는 점유 연장·결과 저장 때 취소를 보고 멈춘다 (계약 4.1) */
  async cancel(request: Request, jobId: string): Promise<ModelJobResponse> {
    const actor = await this.customer(request);
    return this.db.transaction(async (tx) => {
      const job = await this.owned(tx, actor, jobId, true);
      if ((FINISHED as readonly string[]).includes(job.status))
        fail(HttpStatus.CONFLICT, 'MODEL_JOB_FINISHED', { status: job.status });
      const [canceled] = await tx
        .update(modelJobs)
        .set({
          status: 'CANCELED',
          attemptId: null,
          leaseUntil: null,
          updatedAt: sql`statement_timestamp()`,
          finishedAt: sql`statement_timestamp()`,
        })
        .where(
          and(
            eq(modelJobs.id, job.id),
            sql`${modelJobs.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`,
          ),
        )
        .returning();
      if (!canceled) throw new Error('작업 취소 저장 실패');
      await notifyModelJob(tx, canceled.publicId);
      return this.view(tx, canceled);
    });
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

  private async view(db: Db | Tx, job: ModelJob): Promise<ModelJobResponse> {
    const fileIds = [job.sourceFileId, job.resultFileId].filter(
      (value): value is string => value !== null,
    );
    const files = fileIds.length
      ? await db
          .select({ id: uploadedFiles.id, publicId: uploadedFiles.publicId })
          .from(uploadedFiles)
          .where(inArray(uploadedFiles.id, fileIds))
      : [];
    const publicIdOf = (value: string | null) =>
      files.find((file) => file.id === value)?.publicId ?? null;
    const [sourceJob] = job.sourceJobId
      ? await db
          .select({ publicId: modelJobs.publicId })
          .from(modelJobs)
          .where(eq(modelJobs.id, job.sourceJobId))
      : [];
    const output = job.output as ModelJobResponse['output'];
    return {
      jobId: job.publicId,
      kind: job.kind,
      status: job.status,
      stage: job.stage,
      plan: job.plan as ModelJobResponse['plan'],
      output,
      sourceFileId: publicIdOf(job.sourceFileId),
      sourceJobId: sourceJob?.publicId ?? null,
      result: publicResult(job.result),
      failure: publicFailure(job.failure),
      resultFileId: publicIdOf(job.resultFileId),
      queueAhead: await this.queueAhead(db, job),
      createdAt: job.createdAt.toISOString(),
      startedAt: iso(job.startedAt),
      updatedAt: job.updatedAt.toISOString(),
      finishedAt: iso(job.finishedAt),
    };
  }

  /**
   * 내 앞에서 GPU를 쓸 작업 수: 실행 중인 작업 + 먼저 접수되고 마감 전인 대기 작업.
   * 워커는 올라온 모델과 같은 종류를 먼저 집으므로(gpu-jobs.service) 순서는 대략이다
   */
  private async queueAhead(db: Db | Tx, job: ModelJob): Promise<number | null> {
    if (job.status !== 'WAITING_GPU') return null;
    const [ahead] = await db
      .select({ count: count() })
      .from(modelJobs)
      .where(
        or(
          eq(modelJobs.status, 'GPU_RUNNING'),
          and(
            eq(modelJobs.status, 'WAITING_GPU'),
            lt(modelJobs.createdAt, job.createdAt),
            gt(modelJobs.jobDeadlineAt, sql`statement_timestamp()`),
          ),
        ),
      );
    return ahead?.count ?? 0;
  }
}
