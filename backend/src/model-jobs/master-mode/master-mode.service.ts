import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AuthKeys, publicId } from '../../auth/auth-crypto';
import type { AuthUser } from '../../auth/auth.guard';
import { loggableError } from '../../common/api-exception.filter';
import { PeriodicService } from '../../common/periodic-job';
import type { Tx } from '../../common/idempotency.service';
import { uuidv7 } from '../../common/uuid';
import type { Env } from '../../config/env';
import { DRIZZLE, type Db } from '../../db/drizzle.module';
import {
  analysisJobs,
  modelJobs,
  masterModeSettings,
  uploadedFiles,
} from '../../db/schema';
import {
  ANALYSIS_MAX_ATTEMPTS,
  ANALYZER_VERSION,
} from '../../files/analysis-request';
import type { InterpretationResponse } from '../../ai/nl3d-interpretation.types';
import type { PolicySnapshot } from '../../policy/policy.schema';
import {
  selectQuoteAnalysis,
  type AnalysisCandidate,
  type DfmResult,
  type ModelFile,
} from '../../quotes/quote-analysis';
import {
  analysisCandidates,
  findActiveQuotePolicy,
} from '../../quotes/quote.repository';
import { ObjectStorage } from '../../storage/object-storage';
import { signInterpretationId } from '../interpretation-id';
import { notifyModelJob } from '../model-job-events';
import type { ModelJobCreate } from '../model-jobs.schema';
import {
  DEMO_ATTEMPTS,
  DEMO_LEASE_MARGIN_SECONDS,
  demoGenerative,
  demoMeshSchema,
  passedDfm,
  demoSizeMm,
  demoSnapshotOf,
  demoStep,
  demoSummary,
  type DemoMesh,
  type DemoSnapshot,
} from './master-mode';
import { parseStl, toGlb } from './stl-mesh';

/** 분석 화면용 미리보기 STL 읽기 상한. 2만 면 binary STL은 약 1MB */
const DISPLAY_STL_MAX_BYTES = 8 * 1024 * 1024;

type Settings = typeof masterModeSettings.$inferSelect;
type ModelJob = typeof modelJobs.$inferSelect;
type Reader = Db | Tx;

/** 시연에 쓸 수 없는 까닭 (관리자 화면 안내). 비어 있으면 켤 수 있다 */
export type DemoBlocker =
  | 'NO_MODEL'
  | 'ANALYZING'
  | 'ANALYSIS_OUTDATED'
  | 'ANALYSIS_FAILED'
  | 'NO_NAME'
  | 'NO_CUSTOMERS';

/** 시연 결과를 낼 수 있는 상태: 이름 · 모델 · 끝까지 잰 형상 분석이 다 있다 */
export type DemoReady = {
  settings: Settings;
  subjectKo: string;
  source: ModelFile;
  mesh: DemoMesh;
  sizeMm: number;
  candidate: AnalysisCandidate;
};

/** 처음 행이 없으면 꺼진 기본값으로 본다 */
export const DEFAULT_SETTINGS: Settings = {
  id: 1,
  enabled: false,
  delaySeconds: 60,
  subjectKo: null,
  customerIds: [],
  sourceFileId: null,
  previewKey: null,
  modelName: null,
  mesh: null,
  dfmCheckEnabled: true,
  updatedBy: null,
  updatedAt: new Date(0),
};

const TICK_MS = 1_000;

/** 결과 카드의 미리 판정 (계약 7.1 dfmPreview). 견적과 같은 계산으로 정책 기본 재질 하나를 본다 */
function dfmPreview(dfm: DfmResult) {
  return {
    verdict: dfm.verdict ?? 'WARN',
    // 끝까지 잰 분석만 쓰므로(evaluate) 확인하지 못한 규칙이 없다
    unmeasured: [],
    checks: dfm.checks.map((check) => ({
      ruleCode: check.ruleCode,
      verdict: check.verdict,
      ...(check.measured === null ? {} : { measured: check.measured }),
      ...(check.threshold === null ? {} : { threshold: check.threshold }),
    })),
  };
}

/**
 * 말로 만들기 마스터 모드 (master_mode_settings). 켜져 있고 지정한 고객이면
 * 1 해석: Qwen 없이 관리자가 정한 이름의 새로 만들기 답을 준다
 * 2 접수: GPU 대기열에 넣지 않고 실행 중(GPU_RUNNING)으로 만들어, 정한 시간 동안 단계를 넘긴 뒤 관리자 모델로 끝낸다.
 *   워커는 WAITING_* 행만 집으므로 이 작업을 가져가지 않는다. 서버가 멈춰 점유 기한을 넘기면 시도를 다 쓴 작업이라
 *   감시기가 다시 대기열에 넣지 않고 WORKER_LOST로 끝낸다
 * 3 확정: 미리 돌린 형상 분석 결과를 고객 파일의 완료된 분석으로 붙여 제작 조건에서 바로 DFM을 보인다
 */
@Injectable()
export class MasterModeService extends PeriodicService {
  private readonly logger = new Logger(MasterModeService.name);
  /** 결과로 끝내지 못해 이미 오류를 남긴 작업. 점유 기한까지 1초마다 같은 로그가 쌓이지 않게 한 번만 남긴다 */
  private readonly reported = new Set<string>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly storage: ObjectStorage,
    private readonly keys: AuthKeys,
    config: ConfigService<Env, true>,
  ) {
    // 첫 회차도 주기만큼 기다린다
    super(config, { firstMs: TICK_MS, everyMs: TICK_MS });
  }

  protected runFailed(error: unknown): void {
    this.logger.error(`시연 작업 진행 실패: ${loggableError(error)}`);
  }

  async settings(db: Reader = this.db): Promise<Settings> {
    const [row] = await db.select().from(masterModeSettings);
    return row ?? DEFAULT_SETTINGS;
  }

  /** 이 고객에게 시연 결과를 낼지. 꺼졌거나 지정한 고객이 아니거나 준비가 덜 됐으면 null(평소 흐름) */
  async forCustomer(db: Reader, customerId: string): Promise<DemoReady | null> {
    const settings = await this.settings(db);
    if (!settings.enabled || !settings.customerIds.includes(customerId))
      return null;
    const state = await this.readiness(db, settings);
    return 'ready' in state ? state.ready : null;
  }

  /** 시연에 쓸 수 있는지와 못 쓰면 그 까닭 (관리자 화면도 같은 판정을 본다) */
  async readiness(
    db: Reader,
    settings: Settings,
  ): Promise<
    | { ready: DemoReady; dfm: DfmResult }
    | { blockers: DemoBlocker[]; analysisStatus: string | null }
  > {
    const blockers: DemoBlocker[] = [];
    const subjectKo = settings.subjectKo?.trim() ?? '';
    if (!subjectKo) blockers.push('NO_NAME');
    if (settings.customerIds.length === 0) blockers.push('NO_CUSTOMERS');
    const source = settings.sourceFileId
      ? await this.sourceFile(db, settings.sourceFileId)
      : null;
    const parsed = demoMeshSchema.safeParse(settings.mesh);
    const mesh = parsed.success ? parsed.data : null;
    if (!source?.storageKey || !settings.previewKey || !mesh) {
      blockers.push('NO_MODEL');
      return { blockers, analysisStatus: null };
    }
    const [current] = source.currentAnalysisJobId
      ? await db
          .select({ status: analysisJobs.status })
          .from(analysisJobs)
          .where(eq(analysisJobs.id, source.currentAnalysisJobId))
      : [];
    const analysisStatus = current?.status ?? null;
    const evaluated = await this.evaluate(db, source);
    if (!evaluated) {
      let blocker: DemoBlocker = 'ANALYSIS_FAILED';
      if (analysisStatus === 'QUEUED' || analysisStatus === 'RUNNING')
        blocker = 'ANALYZING';
      else if (await this.outdated(db, source)) blocker = 'ANALYSIS_OUTDATED';
      blockers.push(blocker);
      return { blockers, analysisStatus };
    }
    // 결과 화면의 preview.glb는 이 분석의 화면용 미리보기(2만 면)로 만든다. 그 전 분석이면 다시 분석하게 한다 (S15P31D110-452)
    if (!evaluated.candidate.analysis.previewStorageKey) {
      blockers.push(
        analysisStatus === 'QUEUED' || analysisStatus === 'RUNNING'
          ? 'ANALYZING'
          : 'ANALYSIS_OUTDATED',
      );
      return { blockers, analysisStatus };
    }
    if (blockers.length) return { blockers, analysisStatus };
    return {
      ready: {
        settings,
        subjectKo,
        source,
        mesh,
        sizeMm: demoSizeMm(mesh.bboxMm),
        candidate: evaluated.candidate,
      },
      dfm: evaluated.dfm,
    };
  }

  /**
   * 원본 파일의 끝까지 잰 분석과 정책 기본 재질의 판정. 견적이 고르는 것과 같은 기준(selectQuoteAnalysis)이고
   * 지금 분석기 버전의 결과만 쓴다. 없으면 null
   */
  async evaluate(
    db: Reader,
    source: ModelFile,
    materialCode?: string,
  ): Promise<{
    candidate: AnalysisCandidate;
    dfm: DfmResult;
    policy: PolicySnapshot;
  } | null> {
    const active = await findActiveQuotePolicy(db);
    if (!active) return null;
    const { policy } = active;
    const code =
      materialCode ?? policy.materials.find((m) => m.active)?.code ?? null;
    if (!code) return null;
    const candidates = await analysisCandidates(db, [source.id]);
    const selected = selectQuoteAnalysis(
      policy,
      { id: source.id, itemNo: 1, materialCode: code },
      source,
      candidates,
    );
    const candidate = candidates.find(
      (c) => c.analysis.id === selected.analysis?.id,
    );
    if (!selected.complete || !candidate) return null;
    return { candidate, dfm: selected.dfm, policy };
  }

  /**
   * 끝까지 잰 분석은 있지만 모두 옛 분석기 버전 결과인지 (배포로 ANALYZER_VERSION이 바뀐 뒤).
   * 견적은 지금 버전 결과만 쓰므로 다시 분석해야 한다 (MR !460 리뷰)
   */
  private async outdated(db: Reader, source: ModelFile): Promise<boolean> {
    const candidates = await analysisCandidates(db, [source.id]);
    return (
      candidates.length > 0 &&
      candidates.every((c) => c.analysis.analyzerVersion !== ANALYZER_VERSION)
    );
  }

  private async sourceFile(db: Reader, id: string): Promise<ModelFile | null> {
    const [file] = await db
      .select()
      .from(uploadedFiles)
      .where(eq(uploadedFiles.id, id));
    return file && !file.deletedAt ? file : null;
  }

  /** Qwen 대신 주는 해석 (계약 3장 응답 모양). 크기 기본값은 모델의 가장 긴 변 */
  interpretation(actor: AuthUser, ready: DemoReady): InterpretationResponse {
    const generative = demoGenerative();
    return {
      interpretationId: signInterpretationId(
        this.keys,
        publicId('int'),
        actor.id,
        generative,
      ),
      kind: 'GENERATE',
      subjectKo: ready.subjectKo,
      summaryKo: demoSummary(ready.subjectKo, ready.sizeMm),
      plan: {
        generative,
        operations: [
          {
            op: 'RESIZE',
            axis: 'LONGEST',
            targetMm: ready.sizeMm,
            keepProportions: true,
          },
        ],
      },
      questionsKo: [],
      warnings: [],
    };
  }

  /**
   * 시연 작업 행. 접수 검사(진행 중 1건 · 해석 ID)는 부른 쪽이 마쳤다. 크기는 고객이 고친 값 대신 모델 크기로 둔다
   * (결과 카드 '가장 긴 변'이 실제 모델과 맞게)
   */
  async insertJob(
    tx: Tx,
    actor: AuthUser,
    command: ModelJobCreate & { minWallMm: number },
    interpretationId: string | null,
    ready: DemoReady,
  ): Promise<ModelJob> {
    const { settings } = ready;
    const attemptId = uuidv7();
    const snapshot: DemoSnapshot = {
      sourceFileId: ready.source.id,
      previewKey: settings.previewKey!,
      delaySeconds: settings.delaySeconds,
      mesh: ready.mesh,
    };
    const createdAt = sql`statement_timestamp()`;
    const [job] = await tx
      .insert(modelJobs)
      .values({
        id: uuidv7(),
        publicId: publicId('mjb'),
        customerId: actor.id,
        kind: 'GENERATE',
        interpretationId,
        plan: command.plan,
        output: {
          maxDimensionMm: ready.sizeMm,
          minWallMm: command.minWallMm,
        },
        status: 'GPU_RUNNING',
        stage: 'GENERATING_IMAGE',
        attemptId,
        attempts: DEMO_ATTEMPTS,
        leaseUntil: sql`${createdAt} + make_interval(secs => ${settings.delaySeconds + DEMO_LEASE_MARGIN_SECONDS})`,
        gpuOutput: { attemptId, files: {}, demo: snapshot },
        demo: true,
        createdAt,
        startedAt: createdAt,
        updatedAt: createdAt,
        jobDeadlineAt: sql`${createdAt} + interval '30 minutes'`,
      })
      .returning();
    if (!job) throw new Error('시연 작업 생성 실패');
    this.logger.log(
      `시연 작업 접수 ${job.publicId} (${settings.delaySeconds}초 뒤 결과)`,
    );
    return job;
  }

  /** 진행 중인 시연 작업의 단계를 넘기고, 시간이 된 작업을 결과로 끝낸다. 인스턴스가 여러 대여도 조건부 갱신이라 한 번만 바뀐다 */
  async runOnce(now = new Date()): Promise<void> {
    const jobs = await this.db
      .select()
      .from(modelJobs)
      .where(
        and(
          eq(modelJobs.demo, true),
          inArray(modelJobs.status, ['GPU_RUNNING', 'CPU_RUNNING']),
        ),
      );
    // 끝났거나 취소된 작업은 기록에서 지운다
    const running = new Set(jobs.map((job) => job.id));
    for (const id of this.reported)
      if (!running.has(id)) this.reported.delete(id);
    for (const job of jobs) {
      try {
        await this.advance(job, now);
      } catch (error) {
        // 다음 회차에 다시 한다. 점유 기한을 넘기면 감시기가 WORKER_LOST로 끝낸다. 로그는 작업마다 한 번만
        if (this.reported.has(job.id)) continue;
        this.reported.add(job.id);
        this.logger.error(
          `시연 작업 ${job.publicId} 처리 실패(점유 기한까지 다시 시도, 이 작업 로그는 한 번만): ${loggableError(error)}`,
        );
      }
    }
  }

  private async advance(job: ModelJob, now: Date): Promise<void> {
    const snapshot = demoSnapshotOf(job.gpuOutput);
    if (!snapshot || !job.attemptId) return;
    const started = (job.startedAt ?? job.createdAt).getTime();
    const step = demoStep(
      (now.getTime() - started) / 1000,
      snapshot.delaySeconds,
    );
    if (!step) return this.finish(job, snapshot);
    if (step.status === job.status && step.stage === job.stage) return;
    await this.db.transaction(async (tx) => {
      const [moved] = await tx
        .update(modelJobs)
        .set({
          status: step.status,
          stage: step.stage,
          updatedAt: sql`statement_timestamp()`,
        })
        .where(this.stillRunning(job))
        .returning({ publicId: modelJobs.publicId });
      if (moved) await notifyModelJob(tx, moved.publicId);
    });
  }

  /** 취소·다른 처리로 바뀌지 않은 같은 실행일 때만 */
  private stillRunning(job: ModelJob) {
    // 실행 중인 작업에는 시도 id가 있다. 없으면 같은 실행으로 볼 수 없어 어느 행과도 맞지 않게 한다(= NULL 비교와 같음)
    const sameAttempt =
      job.attemptId === null
        ? sql`false`
        : eq(modelJobs.attemptId, job.attemptId);
    return and(
      eq(modelJobs.id, job.id),
      sameAttempt,
      inArray(modelJobs.status, ['GPU_RUNNING', 'CPU_RUNNING']),
    );
  }

  /**
   * 관리자 모델을 이 작업의 결과 키로 복사하고 SUCCEEDED로 끝낸다 (CPU 워커 finish와 같은 칸).
   * 키를 작업마다 두는 것은 실제 결과와 같게 해 확정·말로 고치기(원본 키 검사)가 그대로 돌게 하려는 것이다
   */
  private async finish(job: ModelJob, snapshot: DemoSnapshot): Promise<void> {
    const source = await this.sourceFile(this.db, snapshot.sourceFileId);
    const { mesh } = snapshot;
    const evaluated = source ? await this.evaluate(this.db, source) : null;
    const display = evaluated?.candidate.analysis.previewStorageKey;
    if (!source?.storageKey || !source.sha256 || !evaluated || !display)
      throw new Error('시연 모델 또는 형상 분석을 찾을 수 없습니다');
    const prefix = `model-jobs/${job.publicId}/${job.attemptId}`;
    // preview.glb는 고객 브라우저로 가므로 관리자 원본(snapshot.previewKey) 대신 분석이 만든 화면용 미리보기(2만 면 STL)를
    // GLB로 바꿔 둔다. 실제 CPU 단계의 preview.glb와 같은 면 수 기준 (S15P31D110-452)
    const displayStl = await this.storage.read(display, DISPLAY_STL_MAX_BYTES);
    if (!displayStl) throw new Error('시연 화면용 미리보기 없음');
    await this.storage.write(
      `${prefix}/preview.glb`,
      toGlb(parseStl(displayStl)),
      'model/gltf-binary',
    );
    const files = [
      {
        name: 'result.stl',
        role: 'PRINT',
        contentType: 'model/stl',
        from: source.storageKey,
        sha256: source.sha256,
      },
      {
        name: 'preview.glb',
        role: 'PREVIEW',
        contentType: 'model/gltf-binary',
        from: null,
        sha256: null,
      },
    ];
    const stored = [];
    for (const file of files) {
      const key = `${prefix}/${file.name}`;
      if (file.from && !(await this.storage.copy(file.from, key)))
        throw new Error(`시연 파일 없음: ${file.name}`);
      const head = await this.storage.head(key);
      if (!head) throw new Error(`시연 파일 복사 확인 실패: ${file.name}`);
      stored.push({
        name: file.name,
        role: file.role,
        contentType: file.contentType,
        key,
        sizeBytes: head.sizeBytes,
        ...(file.sha256 ? { sha256: file.sha256 } : {}),
      });
    }
    const result = {
      stageVersion: 'demo',
      files: stored,
      mesh: {
        bboxMm: mesh.bboxMm,
        volumeMm3: mesh.volumeMm3,
        triangleCount: mesh.triangleCount,
        isWatertight: evaluated.candidate.analysis.isWatertight ?? true,
        components: mesh.components,
      },
      dfmPreview: dfmPreview(passedDfm(evaluated.dfm)),
      warnings: [],
    };
    await this.db.transaction(async (tx) => {
      const [done] = await tx
        .update(modelJobs)
        .set({
          status: 'SUCCEEDED',
          result,
          stage: null,
          attemptId: null,
          leaseUntil: null,
          updatedAt: sql`statement_timestamp()`,
          finishedAt: sql`statement_timestamp()`,
        })
        .where(this.stillRunning(job))
        .returning({ publicId: modelJobs.publicId });
      if (done) {
        await notifyModelJob(tx, done.publicId);
        this.logger.log(`시연 작업 완료 ${done.publicId}`);
      }
    });
  }

  /**
   * 시연 결과를 확정한 고객 파일에 미리 돌린 형상 분석을 붙인다: 같은 바이트(sha256)라 분석 키가 같으므로
   * 워커가 재사용할 결과를 곧바로 완료된 분석 작업으로 만든다. 후처리(임베딩·견적 화면 신호)는 완료 신호로 맡긴다.
   * 쓸 수 있는 분석이 없으면 false → 부른 쪽이 평소처럼 분석을 건다
   */
  async attachAnalysis(
    tx: Tx,
    fileId: string,
    job: Pick<ModelJob, 'gpuOutput'>,
  ): Promise<boolean> {
    const snapshot = demoSnapshotOf(job.gpuOutput);
    if (!snapshot) return false;
    const source = await this.sourceFile(tx, snapshot.sourceFileId);
    if (!source?.sha256) return false;
    const evaluated = await this.evaluate(tx, source);
    if (!evaluated) return false;
    const { analysis } = evaluated.candidate;
    if (analysis.analyzerVersion !== ANALYZER_VERSION) return false;
    const queuedAt = sql`statement_timestamp()`;
    const [created] = await tx
      .insert(analysisJobs)
      .values({
        id: uuidv7(),
        fileId,
        trigger: 'UPLOAD',
        analysisKey: analysis.analysisKey,
        analyzerVersion: ANALYZER_VERSION,
        status: 'SUCCEEDED',
        maxAttempts: ANALYSIS_MAX_ATTEMPTS,
        meshAnalysisId: analysis.id,
        reused: true,
        queuedAt,
        queueDeadlineAt: sql`${queuedAt} + interval '30 minutes'`,
        jobDeadlineAt: sql`${queuedAt} + interval '90 minutes'`,
        finishedAt: queuedAt,
      })
      .returning({ id: analysisJobs.id });
    if (!created) throw new Error('시연 분석 작업 생성 실패');
    await tx
      .update(uploadedFiles)
      .set({ sha256: source.sha256, currentAnalysisJobId: created.id })
      .where(eq(uploadedFiles.id, fileId));
    await tx.execute(
      sql`SELECT pg_notify('analysis_events', ${String(created.id)})`,
    );
    return true;
  }
}
