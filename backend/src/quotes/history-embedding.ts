import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { loggableError } from '../common/api-exception.filter';
import { startPeriodicJob, type PeriodicJob } from '../common/periodic-job';
import { uuidv7 } from '../common/uuid';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import {
  aiCallLogs,
  analysisJobs,
  meshAnalyses,
  printHistory,
  quoteItems,
  quotes,
} from '../db/schema';
import {
  EMBED_TIMEOUT_MS,
  notActiveVersion,
  QuoteRagService,
  type ShapeEmbedding,
} from './quote-rag.service';

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 24 * 60 * 60_000;
const MAX_FAILURES_IN_A_ROW = 3; // AI가 꺼져 있으면 건마다 30초씩 기다리지 않고 다음 회차로 미룬다
const OPEN_QUOTE = ['DRAFT', 'QUOTED', 'IN_REVIEW'] as const;

type Target = {
  features: Record<string, number>;
  log: { printHistoryId: string } | { meshAnalysisId: string };
  save: (embedding: ShapeEmbedding) => Promise<boolean>;
};
export type EmbedResult = { embedded: number; failed: number; left: number };

/**
 * 한 대상의 벡터를 30초 제한으로 만들고 EMBED 기록을 남긴다. stop(서버 종료)은 진행 중인 호출도 끊는다.
 * 끊은 호출은 제공자 실패와 구분해 ABORTED로 남긴다. 시간 초과는 latencyMs로 구분한다
 */
async function embedOne(
  db: Db,
  rag: QuoteRagService,
  target: Target,
  stop?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(EMBED_TIMEOUT_MS);
  const started = Date.now();
  const created = await rag.createEmbedding(
    target.features,
    stop ? AbortSignal.any([stop, timeout]) : timeout,
  );
  let error: 'ABORTED' | 'EMBED_FAILED' | null = null;
  if (!created) error = stop?.aborted ? 'ABORTED' : 'EMBED_FAILED';
  await db.insert(aiCallLogs).values({
    id: uuidv7(),
    kind: 'EMBED',
    ...target.log,
    embeddingVersion: rag.activeVersion,
    inputText: JSON.stringify(target.features),
    latencyMs: Date.now() - started,
    error,
  });
  return { created, error };
}

/** 하나씩 만들고 저장한다. 연속 3번 실패하거나 서버가 멈추면 남은 대상(끊은 것 포함)은 다음 회차로 넘긴다 */
async function embedAll(
  db: Db,
  rag: QuoteRagService,
  targets: readonly Target[],
  stop?: AbortSignal,
): Promise<EmbedResult> {
  const result = { embedded: 0, failed: 0, left: 0 };
  let inARow = 0;
  for (const [index, target] of targets.entries()) {
    const rest = { ...result, left: targets.length - index };
    if (inARow >= MAX_FAILURES_IN_A_ROW || stop?.aborted) return rest;
    const { created, error } = await embedOne(db, rag, target, stop);
    if (error === 'ABORTED') return rest;
    if (created) {
      inARow = 0;
      if (await target.save(created)) result.embedded++;
    } else {
      inARow++;
      result.failed++;
    }
  }
  return result;
}

/**
 * 특징값이 있고 활성 버전 벡터가 없는 이력을 채운다 (ERD 3.15). 활성 버전이 없으면 null.
 * 그사이 특징값이 바뀌었거나 이미 활성 버전이 된 행에는 저장하지 않는다.
 * shortcut: 옛 버전 서버가 같이 돌면 새 버전 벡터를 옛 버전으로 되돌릴 수 있음, 서버가 여러 대가 되면 버전 순서를 비교
 */
export async function embedHistory(
  db: Db,
  rag: QuoteRagService,
  stop?: AbortSignal,
): Promise<EmbedResult | null> {
  const version = rag.activeVersion;
  if (!version) return null;
  const rows = await db
    .select({ id: printHistory.id, features: printHistory.features })
    .from(printHistory)
    .where(
      and(
        isNotNull(printHistory.features),
        notActiveVersion(printHistory, version),
      ),
    )
    .orderBy(asc(printHistory.historyNo));
  const save =
    (row: (typeof rows)[number]) =>
    async ({ vector, embeddingVersion }: ShapeEmbedding) =>
      (
        await db
          .update(printHistory)
          .set({ embedding: vector, embeddingVersion })
          .where(
            and(
              eq(printHistory.id, row.id),
              sql`${printHistory.features} = ${JSON.stringify(row.features)}::jsonb`,
              notActiveVersion(printHistory, embeddingVersion),
            ),
          )
          .returning({ id: printHistory.id })
      ).length > 0;
  return embedAll(
    db,
    rag,
    rows.map((row) => ({
      features: row.features!,
      log: { printHistoryId: row.id },
      save: save(row),
    })),
    stop,
  );
}

/**
 * 백필 전용: 열린 견적(DRAFT·QUOTED·IN_REVIEW) 품목 파일의 성공한 분석 메시 중 활성 버전 벡터가 없는 것.
 * 분석 후처리처럼 수리에 실패한 메시는 만들지 않는다
 */
export async function embedOpenQuoteMeshes(
  db: Db,
  rag: QuoteRagService,
): Promise<EmbedResult | null> {
  const version = rag.activeVersion;
  if (!version) return null;
  const rows = await db
    .selectDistinct({ id: meshAnalyses.id, features: meshAnalyses.features })
    .from(quoteItems)
    .innerJoin(quotes, eq(quotes.id, quoteItems.quoteId))
    .innerJoin(
      analysisJobs,
      and(
        eq(analysisJobs.fileId, quoteItems.fileId),
        eq(analysisJobs.status, 'SUCCEEDED'),
      ),
    )
    .innerJoin(meshAnalyses, eq(meshAnalyses.id, analysisJobs.meshAnalysisId))
    .where(
      and(
        inArray(quotes.status, OPEN_QUOTE),
        isNotNull(meshAnalyses.features),
        ne(meshAnalyses.repairStatus, 'FAILED'),
        notActiveVersion(meshAnalyses, version),
      ),
    );
  return embedAll(
    db,
    rag,
    rows.map((row) => ({
      features: row.features!,
      log: { meshAnalysisId: row.id },
      save: (embedding) => rag.saveEmbedding(db, row, embedding),
    })),
  );
}

export async function historyCoverage(
  db: Pick<Db, 'select'>,
  version: string | null,
): Promise<{ total: number; active: number }> {
  const [row] = await db
    .select({
      total: sql<number>`count(*)`.mapWith(Number),
      active:
        sql<number>`count(*) FILTER (WHERE ${printHistory.embedding} IS NOT NULL AND ${printHistory.embeddingVersion} = ${version})`.mapWith(
          Number,
        ),
    })
    .from(printHistory);
  return row ?? { total: 0, active: 0 };
}

/** 이력 중 활성 버전 벡터가 없는 것이 있으면 경고 문구. 같은 재질 견적은 출력 이력 보정 없이(계수 1.0) 나간다 (ERD 3.15) */
export function coverageWarning(
  { total, active }: { total: number; active: number },
  version: string | null,
): string | null {
  if (active >= total) return null;
  return version
    ? `활성 버전(${version}) 벡터가 있는 출력 이력 ${active}/${total}건. 백필 누락이면 db:backfill-embeddings 실행`
    : `임베딩 제공자가 없어 출력 이력 ${total}건을 RAG에 쓸 수 없음. 이 재질들의 견적은 출력 이력 보정 없이(계수 1.0) 나감`;
}

/**
 * 이력 벡터 매일 복구 (ERD 3.15): 가져오기 때 실패 등으로 활성 버전 벡터가 없는 이력을 채우고, 그래도 모자라면 경고한다.
 * 기동 1분 뒤 첫 회차가 기동 점검을 겸한다. 메시는 감시기 5가 맡는다.
 * shortcut: 서버가 여러 대면 대마다 같은 이력으로 제공자를 부름(저장은 한 번), 여러 대가 되면 advisory lock으로 한 대만
 */
@Injectable()
export class HistoryEmbeddingJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(HistoryEmbeddingJob.name);
  private job: PeriodicJob | undefined;
  private readonly stopping = new AbortController();

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly rag: QuoteRagService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    this.job = startPeriodicJob(
      () => this.runOnce(),
      (error) =>
        this.logger.error(`출력 이력 벡터 복구 실패: ${loggableError(error)}`),
      { firstMs: FIRST_RUN_MS, everyMs: INTERVAL_MS },
    );
  }

  /** 버전을 바꾼 직후처럼 대상이 많아도 종료를 오래 막지 않게 진행 중인 호출을 끊는다 */
  async onModuleDestroy(): Promise<void> {
    this.stopping.abort();
    await this.job?.stop();
  }

  async runOnce(): Promise<EmbedResult | null> {
    const result = await embedHistory(this.db, this.rag, this.stopping.signal);
    if (this.stopping.signal.aborted) return result; // 종료 중에 끊은 것은 실패로 알리지 않는다
    if (result?.failed)
      this.logger.warn(
        `출력 이력 벡터 ${result.failed}건 생성 실패, ${result.left}건은 다음 회차로`,
      );
    const version = this.rag.activeVersion;
    const warning = coverageWarning(
      await historyCoverage(this.db, version),
      version,
    );
    if (warning) this.logger.warn(warning);
    return result;
  }
}
