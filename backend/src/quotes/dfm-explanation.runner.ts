import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import {
  canApplyDfmExplanation,
  DfmExplanationService,
} from '../ai/dfm-explanation.service';
import {
  EXPLANATION_VERSION,
  explanationFactsFromChecks,
  type DfmExplanationProvider,
  type ExplanationBatch,
  type ExplanationInput,
} from '../ai/dfm-explanation.types';
import { maskIntakeLog } from '../ai/intake-log';
import { sharedModelQueue } from '../ai/model-queue';
import { QwenDfmExplanationProvider } from '../ai/qwen-dfm-explanation.provider';
import { uuidv7 } from '../common/uuid';
import { notifyQuote } from './quote-events';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import * as s from '../db/schema';
import type { DfmCheck } from '../dfm/dfm-rules';

/** 커밋한 리비전의 품목별 DFM 판정 (persistRevision이 만든다) */
export type DfmExplanationJob = {
  quoteId: string;
  quoteNo: string;
  quoteRevisionId: string;
  policyVersion: string;
  items: {
    quoteRevisionItemId: string;
    meshAnalysisId: string;
    materialCode: string | null;
    checks: DfmCheck[];
  }[];
};
type JobItem = DfmExplanationJob['items'][number];

/** 실제 응답 4.1~4.5초(docs/ai/242) + 다른 AI 호출과 같이 쓰는 대기열 대기. 응답 뒤에 돌아서 고객을 기다리게 하지 않는다 */
const EXPLAIN_TIMEOUT_MS = 15_000;
/** 인스턴스에 밀린 설명 상한(품목 하나 약 4.5초 → 약 4분). 넘으면 새 품목은 기본 문구로 둔다 (옵션 변경 반복 등으로 무한히 쌓이지 않게) */
export const MAX_PENDING_EXPLANATIONS = 50;

/** 모델이 답했을 때만 형식 검증 결과가 있다 */
function schemaValid(result: ExplanationBatch): boolean | null {
  if (result.outcome === 'AI') return true;
  if (result.failureCode === 'MODEL_INVALID_OUTPUT') return false;
  return null;
}

/** null = DFM 설명 꺼짐 (`DFM_EXPLAIN_ENABLE_MODEL=0`) */
export const DFM_EXPLANATION_MODEL = Symbol('DFM_EXPLANATION_MODEL');

export function createDfmExplanationModel(
  config: ConfigService<Env, true>,
): DfmExplanationProvider | null {
  if (config.get('DFM_EXPLAIN_ENABLE_MODEL', { infer: true }) !== '1')
    return null;
  const unlimited =
    config.get('AI_MODEL_CALL_LIMIT_MODE', { infer: true }) === 'unlimited';
  return new QwenDfmExplanationProvider(
    {
      enabled: true,
      baseUrl: config.get('QWEN_BASE_URL', { infer: true }),
      apiKey: config.get('QWEN_API_KEY', { infer: true }),
      model: config.get('QWEN_MODEL', { infer: true }),
      maxCalls: unlimited
        ? Number.MAX_SAFE_INTEGER
        : config.get('AI_MVP_MAX_MODEL_CALLS', { infer: true }),
      timeoutMs: EXPLAIN_TIMEOUT_MS,
    },
    sharedModelQueue,
  );
}

/**
 * 핀 분리로 나눈 미세 피처 문구는 AI 설명의 일반 미측정 문장으로 덮지 않는다 (DFM-11).
 * 벽 두께 제외 관측 안내도 AI가 '벽이 얇아요'로 바꾸면 뜻이 달라져 기본 문구를 둔다
 */
function explainable(checks: DfmCheck[]) {
  return checks.filter((check) => !check.pinSplit && !check.wallNotice);
}

/**
 * F2-04: 견적 커밋 뒤 DFM 판정(WARN·FAIL)을 고객 언어 설명으로 바꿔 `dfm_results`에 채운다 (ERD 4.12).
 * 실패·시간 초과면 저장된 기본 문구를 그대로 두고 견적 흐름에는 영향이 없다. 재시작하면 진행 중이던 설명은 버린다.
 * 인스턴스마다 한 번에 1개씩 차례로 돈다 → 공용 대기열(동시 4) 중 최대 1자리만 써서 주문 해석·3D 해석을 밀어내지 않고,
 * 품목마다 기한은 자기 차례에 시작한다
 */
@Injectable()
export class DfmExplanationRunner implements BeforeApplicationShutdown {
  private readonly logger = new Logger(DfmExplanationRunner.name);
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private closing = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    @Inject(DFM_EXPLANATION_MODEL)
    private readonly model: DfmExplanationProvider | null,
  ) {}

  /** 트랜잭션이 커밋된 뒤에만 부른다. 기다리지 않는다 */
  start(job: DfmExplanationJob | undefined): void {
    const model = this.model;
    if (!job || !model || this.closing) return;
    for (const item of job.items) {
      // 설명할 WARN·FAIL이 없으면 모델을 부르지 않으므로 차례·상한에 넣지 않는다
      if (explainable(item.checks).every((check) => check.verdict === 'PASS'))
        continue;
      if (this.pending >= MAX_PENDING_EXPLANATIONS) {
        this.logger.warn(
          `밀린 DFM 설명이 ${MAX_PENDING_EXPLANATIONS}개라 기본 문구로 둠 (revisionItem ${item.quoteRevisionItemId})`,
        );
        continue;
      }
      this.pending++;
      // explain은 예외를 밖으로 던지지 않는다
      this.tail = this.tail.then(async () => {
        try {
          if (!this.closing) await this.explain(model, job, item);
        } finally {
          this.pending--;
        }
      });
    }
  }

  /** 밀린 설명이 모두 끝날 때까지 (시험용) */
  async settled(): Promise<void> {
    await this.tail;
  }

  /** 종료 때 기다리지 않는다(컨테이너는 10초 뒤 강제 종료). 아직 차례가 안 온 설명은 건너뛰고 기본 문구로 남는다 */
  beforeApplicationShutdown() {
    this.closing = true;
  }

  private async explain(
    model: DfmExplanationProvider,
    job: DfmExplanationJob,
    item: JobItem,
  ) {
    try {
      if (!item.materialCode) return;
      const input: ExplanationInput = {
        context: {
          quoteRevisionId: job.quoteRevisionId,
          quoteRevisionItemId: item.quoteRevisionItemId,
          meshAnalysisId: item.meshAnalysisId,
          policyVersion: job.policyVersion,
          materialCode: item.materialCode,
        },
        checks: explanationFactsFromChecks(explainable(item.checks)),
      };
      const call: { rawOutput?: string; model?: string } = {};
      const recorded: DfmExplanationProvider = {
        complete: async (request, signal) => {
          const response = await model.complete(request, signal);
          call.rawOutput = response.rawOutput;
          call.model = response.model;
          return response;
        },
      };
      const started = performance.now();
      const { initial, completion } = new DfmExplanationService(
        recorded,
        EXPLAIN_TIMEOUT_MS,
      ).start(input);
      if (initial.outcome === 'SKIPPED') return;
      const result = await completion;
      await this.save(job, item, input, result, {
        ...call,
        latencyMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      // 입력 계약 위반(판정·수치 모순 등)이나 저장 실패. 기본 문구는 그대로 남는다
      this.logger.warn(
        `DFM 설명을 건너뜀 (revisionItem ${item.quoteRevisionItemId}): ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private async save(
    { quoteId, quoteNo }: DfmExplanationJob,
    item: JobItem,
    input: ExplanationInput,
    result: ExplanationBatch,
    call: { rawOutput?: string; model?: string; latencyMs: number },
  ) {
    // requestId는 결과 자신의 것이라 그 비교는 늘 참이다. 늦은 답은 아래 조건부 UPDATE(기본 문구 그대로인 행만)가 막는다
    const ai = canApplyDfmExplanation(result, input, result.requestId)
      ? result.checks.filter((row) => row.explanationSource === 'AI')
      : [];
    await this.db.transaction(async (tx) => {
      let applied = 0;
      for (const row of ai) {
        // 기본 문구 그대로인 행만 바꾼다 (이미 AI로 바뀌었거나 다른 사실이면 덮어쓰지 않음)
        const updated = await tx
          .update(s.dfmResults)
          .set({
            explanation: row.explanation,
            explanationSource: 'AI',
            explanationModel: row.explanationModel,
            explanationPromptVersion: row.explanationPromptVersion,
          })
          .where(
            and(
              eq(s.dfmResults.quoteRevisionItemId, item.quoteRevisionItemId),
              eq(s.dfmResults.ruleCode, row.ruleCode),
              eq(s.dfmResults.explanationSource, 'DEFAULT'),
              eq(s.dfmResults.explanation, row.defaultExplanation),
            ),
          )
          .returning({ id: s.dfmResults.id });
        applied += updated.length;
      }
      await tx.insert(s.aiCallLogs).values({
        id: uuidv7(),
        kind: 'DFM_EXPLAIN',
        quoteId,
        attemptNo: 1,
        inputText: maskIntakeLog(JSON.stringify(input)),
        rawOutput:
          call.rawOutput === undefined ? null : maskIntakeLog(call.rawOutput),
        result: {
          quoteRevisionItemId: item.quoteRevisionItemId,
          requestId: result.requestId,
          snapshotHash: result.snapshotHash,
          outcome: result.outcome,
          applied,
          explanations: ai.map((row) => ({
            ruleCode: row.ruleCode,
            explanation: row.explanation,
          })),
        },
        schemaValid: schemaValid(result),
        model: call.model ?? null,
        promptVersion: EXPLANATION_VERSION,
        latencyMs: call.latencyMs,
        error: result.failureCode,
      });
      // 바뀐 문구가 있을 때만: 보고 있는 견적 화면이 다시 읽는다 (기본 문구 그대로면 보내지 않음)
      if (applied) await notifyQuote(tx, quoteNo);
    });
  }
}
