import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { AccessTokenAuthenticator, type AuthUser } from '../auth/auth.guard';
import { AuthKeys, publicId } from '../auth/auth-crypto';
import { RateLimitService } from '../auth/rate-limit.service';
import { ApiError } from '../common/api-error';
import { parseBody } from '../common/validation';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  aiCallLogs,
  analysisJobs,
  meshAnalyses,
  modelJobs,
  uploadedFiles,
} from '../db/schema';
import { maskIntakeLog } from '../ai/intake-log';
import {
  interpretNl3d,
  InterpretationFailure,
  type InterpretationAttempt,
} from '../ai/nl3d-interpretation';
import {
  Nl3dInterpretationProvider,
  NL3D_PROMPT_VERSION,
  NL3D_TIMEOUT_MS,
  type InterpretationInput,
} from '../ai/nl3d-interpretation.types';
import { signInterpretationId } from './interpretation-id';
import {
  modelInterpretRequestSchema,
  modelInterpretationText,
} from './model-interpretation.schema';
import { storedResultBbox, storedResultFile } from './model-job-stored-result';
import { findSourceSubject } from './source-subject';
import { MasterModeService } from './master-mode/master-mode.service';

export const MODEL_INTERPRET_HOURLY_LIMIT = 30;
type SourceCommand = {
  sourceFileId?: string | null | undefined;
  sourceJobId?: string | null | undefined;
};

function sourceOrigin(command: SourceCommand) {
  if (command.sourceFileId) return { sourceOrigin: 'UPLOAD' as const };
  if (command.sourceJobId) return { sourceOrigin: 'MODEL_JOB' as const };
  return {};
}

/** 호출 기록의 결과: 모양이 틀림 → FAILED, 거절 분류가 있음 → REJECTED */
function attemptOutcome(
  attempt: Pick<InterpretationAttempt, 'schemaValid' | 'category'>,
): 'FAILED' | 'REJECTED' | 'SUCCESS' {
  if (!attempt.schemaValid) return 'FAILED';
  return attempt.category ? 'REJECTED' : 'SUCCESS';
}

function unavailable() {
  return new (class extends ApiError {
    override readonly retryAfterSeconds = 5;
  })(
    HttpStatus.SERVICE_UNAVAILABLE,
    'AI_UNAVAILABLE',
    'AI 해석을 사용할 수 없습니다. 잠시 뒤 다시 시도해 주세요.',
  );
}

/** 해석만 수행한다. model_jobs 접수·상태·GPU/CPU 경로는 바꾸지 않는다. */
@Injectable()
export class ModelInterpretationService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly access: AccessTokenAuthenticator,
    private readonly rateLimit: RateLimitService,
    private readonly provider: Nl3dInterpretationProvider,
    private readonly keys: AuthKeys,
    private readonly demo: MasterModeService,
  ) {}

  async interpret(request: Request, body: unknown) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.execute(request, body, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(unavailable());
          }, NL3D_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async execute(request: Request, body: unknown, signal: AbortSignal) {
    const actor = await this.access.authenticate(request);
    if (actor.role !== 'CUSTOMER')
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '고객만 3D 해석을 요청할 수 있습니다',
      );
    const command = parseBody(modelInterpretRequestSchema, body);
    // 시연 모드: 지정한 고객의 새로 만들기·다 만든 모양 고치기는 어떤 문장이든 관리자가 정한 모델을 만든다.
    // 올린 파일 고치기는 평소대로 해석한다. Qwen을 부르지 않으므로 해석 한도도 세지 않는다
    if (!command.sourceFileId) {
      const ready = await this.demo.forCustomer(this.db, actor.id);
      if (ready) return this.demo.interpretation(actor, ready);
    }
    const input: InterpretationInput = {
      text: modelInterpretationText(command),
      source: await this.commandSource(actor, command),
      ...sourceOrigin(command),
    };
    await this.rateLimit.consume(
      `model-interpret:${actor.id}`,
      MODEL_INTERPRET_HOURLY_LIMIT,
      3600,
    );
    if (signal.aborted) throw unavailable();
    const traceId = publicId('int');
    let result: Awaited<ReturnType<typeof interpretNl3d>>;
    try {
      result = await interpretNl3d(this.provider, input, signal);
    } catch (error) {
      if (!(error instanceof InterpretationFailure)) throw error;
      await this.record(input, traceId, error.attempts);
      throw unavailable();
    }
    // 접수 때 이 해석이 낸 생성형 단계 그대로인지 확인하는 서명을 붙인다
    const interpretationId = signInterpretationId(
      this.keys,
      traceId,
      actor.id,
      result.answer.plan?.generative ?? null,
    );
    await this.record(input, interpretationId, result.attempts);
    return { interpretationId, ...result.answer };
  }

  /** 고칠 원본: 올린 파일 또는 다 만든 내 작업. 새로 만들기면 null */
  private async commandSource(actor: AuthUser, command: SourceCommand) {
    if (command.sourceFileId) return this.source(actor, command.sourceFileId);
    if (command.sourceJobId) return this.sourceJob(actor, command.sourceJobId);
    return null;
  }

  private async record(
    input: InterpretationInput,
    interpretationId: string,
    attempts: InterpretationAttempt[],
  ) {
    await this.db.insert(aiCallLogs).values(
      attempts.map((attempt) => ({
        id: uuidv7(),
        kind: 'NL3D_INTERPRET' as const,
        attemptNo: attempt.attemptNo,
        inputText: maskIntakeLog(input.text),
        rawOutput: null,
        result: {
          interpretationId,
          category: attempt.category,
          outcome: attemptOutcome(attempt),
        },
        schemaValid: attempt.schemaValid,
        model: attempt.model,
        promptVersion: NL3D_PROMPT_VERSION,
        latencyMs: attempt.latencyMs,
        error: attempt.error,
      })),
    );
  }

  /**
   * 다 만든 내 작업을 원본으로 고칠 때(178, 계약 8.2): 그 작업의 result.stl은 mm STL이고 크기는 CPU 단계가 잰 bbox다.
   * 접수(POST /model-jobs)와 같은 기준으로 404·409·410을 낸다
   */
  private async sourceJob(
    actor: AuthUser,
    jobId: string,
  ): Promise<NonNullable<InterpretationInput['source']>> {
    const [job] = await this.db
      .select()
      .from(modelJobs)
      .where(
        and(eq(modelJobs.publicId, jobId), eq(modelJobs.customerId, actor.id)),
      );
    if (!job)
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        '작업을 찾을 수 없습니다',
      );
    if (job.status !== 'SUCCEEDED')
      throw new ApiError(
        HttpStatus.CONFLICT,
        'MODEL_JOB_NOT_SUCCEEDED',
        '고칠 원본 작업을 아직 다 만들지 않았거나 실패했습니다',
        { status: job.status },
      );
    const bboxMm = storedResultBbox(job);
    if (!bboxMm || !storedResultFile(job, 'PRINT'))
      throw new ApiError(
        HttpStatus.GONE,
        'MODEL_JOB_RESULT_GONE',
        '원본 작업의 결과 파일을 찾을 수 없습니다. 다시 만든 뒤 고쳐 주세요',
      );
    // 원본이 무엇인지(예: baby cat) 함께 보내야 "귀를 크게" 같은 부위 지칭을 되묻지 않는다.
    // 거슬러 올라간 작업은 계획만 읽으므로 상태·결과 파일은 보지 않는다
    const subject = await findSourceSubject(job, async (id) => {
      const [row] = await this.db
        .select({ plan: modelJobs.plan, sourceJobId: modelJobs.sourceJobId })
        .from(modelJobs)
        .where(and(eq(modelJobs.id, id), eq(modelJobs.customerId, actor.id)));
      return row;
    });
    return { format: 'STL', unit: 'MM', bboxMm, ...(subject && { subject }) };
  }

  private async source(
    actor: AuthUser,
    fileId: string,
  ): Promise<NonNullable<InterpretationInput['source']>> {
    const [file] = await this.db
      .select()
      .from(uploadedFiles)
      .where(eq(uploadedFiles.publicId, fileId));
    if (file?.ownerId !== actor.id || file.kind !== 'MODEL')
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        '파일을 찾을 수 없습니다',
      );
    if (file.deletedAt)
      throw new ApiError(
        HttpStatus.GONE,
        'FILE_DELETED',
        '원본 파일이 삭제되었습니다',
      );
    if (file.status !== 'UPLOADED' || !['STL', 'OBJ'].includes(file.format))
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'FILE_INVALID',
        '편집에 쓸 수 없는 파일입니다',
      );
    if (!file.storageKey)
      throw new ApiError(
        HttpStatus.GONE,
        'FILE_DELETED',
        '원본 파일이 삭제되었습니다',
      );
    const [row] = await this.db
      .select({ mesh: meshAnalyses })
      .from(analysisJobs)
      .innerJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
      .where(
        and(
          eq(analysisJobs.fileId, file.id),
          eq(analysisJobs.status, 'SUCCEEDED'),
          eq(meshAnalyses.unit, file.unit),
        ),
      )
      .orderBy(desc(analysisJobs.finishedAt), desc(analysisJobs.id))
      .limit(1);
    const mesh = row?.mesh;
    const sizes = [mesh?.bboxXMm, mesh?.bboxYMm, mesh?.bboxZMm];
    if (
      !mesh ||
      sizes.some(
        (value) =>
          value === null ||
          value === undefined ||
          !Number.isFinite(Number(value)) ||
          Number(value) <= 0,
      )
    )
      throw new ApiError(
        HttpStatus.CONFLICT,
        'FILE_NOT_READY',
        '원본 파일의 크기 분석이 아직 완료되지 않았습니다',
      );
    return {
      format: file.format as 'STL' | 'OBJ',
      unit: file.unit,
      bboxMm: {
        x: Number(mesh.bboxXMm),
        y: Number(mesh.bboxYMm),
        z: Number(mesh.bboxZMm),
      },
    };
  }
}
