import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, eq, isNull, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { meshAnalyses, printHistory } from '../db/schema';
import type { Tx } from '../common/idempotency.service';
import type { RagHistory } from '../pricing/pricing-engine';
import type { AnalysisRow } from './quote-analysis';
import { ShapeFeatureEmbeddingProvider } from '../ai/shape-embedding';

export type ShapeEmbedding = { vector: number[]; embeddingVersion: string };

/** AI114에서 활성 버전·특징 함수를 제공한다. DB에 남은 버전을 활성 버전으로 추측하지 않는다. */
export abstract class ShapeEmbeddingProvider {
  abstract readonly embeddingVersion: string | null;
  abstract embedShape(
    features: Record<string, number>,
    signal: AbortSignal,
  ): Promise<ShapeEmbedding | null>;
}
@Injectable()
export class UnavailableShapeEmbeddingProvider extends ShapeEmbeddingProvider {
  readonly embeddingVersion = null;
  embedShape() {
    return Promise.resolve(null);
  }
}
/** 서버와 스크립트(이력 가져오기·백필)가 같은 제공자를 쓰도록 한 곳에서 만든다. AI -114 특징 벡터 */
export function createShapeEmbeddingProvider(): ShapeEmbeddingProvider {
  return new ShapeFeatureEmbeddingProvider();
}
export type RagResult = {
  available: boolean;
  embeddingVersion: string | null;
  matches: RagHistory[];
};
const usableVector = (v: readonly number[]) =>
  v.length > 0 &&
  v.length <= 16000 &&
  v.every(Number.isFinite) &&
  v.some((n) => n !== 0);

/** 분석 후처리·이력 백필의 한 번 호출 제한. 감시기 5의 재처리 간격(5분)보다 짧게 */
export const EMBED_TIMEOUT_MS = 30_000;

/** 활성 버전 벡터가 없는 행 (메시·이력 공통, ERD 3.15의 `embedding_version IS DISTINCT FROM :new`) */
export const notActiveVersion = (
  t: { embedding: AnyPgColumn; embeddingVersion: AnyPgColumn },
  version: string,
) =>
  or(
    isNull(t.embedding),
    sql`${t.embeddingVersion} IS DISTINCT FROM ${version}`,
  );

@Injectable()
export class QuoteRagService {
  private readonly logger = new Logger(QuoteRagService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly provider: ShapeEmbeddingProvider,
  ) {}

  /** 이 배포의 활성 버전. 제공자가 없으면 null */
  get activeVersion(): string | null {
    return this.provider.embeddingVersion;
  }

  /** 특징값이 있고 활성 버전 임베딩이 없는 메시. 활성 버전이 없으면 만들 수 없으므로 false */
  needsEmbedding(
    row: Pick<AnalysisRow, 'features' | 'embedding' | 'embeddingVersion'>,
  ): boolean {
    const version = this.activeVersion;
    return (
      !!version &&
      !!row.features &&
      (!row.embedding || row.embeddingVersion !== version)
    );
  }

  /**
   * 트랜잭션 밖에서 부른다. 실패·중단·다른 버전·쓸 수 없는 벡터면 null (실패를 이력 없음으로 해석하지 않는다).
   * shortcut: 같은 메시 동시 호출 합치기·동시 호출 상한 없음 (ERD 3.15). 지금 제공자(AI114)는 로컬 계산이라 불필요, 모델 호출 제공자로 바꿀 때 추가
   */
  async createEmbedding(
    features: Record<string, number>,
    signal: AbortSignal,
  ): Promise<ShapeEmbedding | null> {
    const version = this.activeVersion;
    if (!version || signal.aborted) return null;
    // 제공자가 signal을 무시해도 기한에 돌아온다
    const aborted = new Promise<null>((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    );
    try {
      const result = await Promise.race([
        this.provider.embedShape(features, signal),
        aborted,
      ]);
      return !signal.aborted &&
        result?.embeddingVersion === version &&
        usableVector(result.vector)
        ? result
        : null;
    } catch {
      return null;
    }
  }

  /** 검증한 버전 그대로 저장한다. 그사이 특징값이 바뀌었거나 이미 그 버전인 메시에는 저장하지 않는다 (저장했으면 true) */
  async saveEmbedding(
    db: Pick<Db, 'update'>,
    row: Pick<AnalysisRow, 'id' | 'features'>,
    { vector, embeddingVersion }: ShapeEmbedding,
  ): Promise<boolean> {
    const saved = await db
      .update(meshAnalyses)
      .set({ embedding: vector, embeddingVersion })
      .where(
        and(
          eq(meshAnalyses.id, row.id),
          sql`${meshAnalyses.features} = ${JSON.stringify(row.features)}::jsonb`,
          notActiveVersion(meshAnalyses, embeddingVersion),
        ),
      )
      .returning({ id: meshAnalyses.id });
    return saved.length > 0;
  }

  /** AI 생성은 업무 잠금 밖에서 최대 5초. 실패는 검색 때 available false(계수 1.0, 경고 로그)로 구분한다. */
  async prepare(rows: readonly AnalysisRow[]) {
    const controller = new AbortController();
    const pending = rows.filter((r) => this.needsEmbedding(r));
    if (!pending.length) return;
    const work = async () => {
      while (pending.length && !controller.signal.aborted) {
        const row = pending.shift();
        if (!row?.features) continue;
        const embedding = await this.createEmbedding(
          row.features,
          controller.signal,
        );
        if (embedding)
          await this.saveEmbedding(this.db, row, embedding).catch(
            () => undefined,
          );
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(Array.from({ length: Math.min(4, pending.length) }, work)),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            controller.abort();
            resolve();
          }, 5000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async search(
    tx: Tx,
    row: AnalysisRow,
    materialCode: string,
    topK: number,
    /** 검색을 못 했을 때 경고 로그를 남긴다. 조건마다 부르는 미리보기는 false */
    warn = true,
  ): Promise<RagResult> {
    try {
      const result = await tx.transaction((savepoint) =>
        this.retrieve(savepoint, row, materialCode, topK),
      );
      // 검색을 못 해도 견적은 계수 1.0으로 나가고 검토로 가지 않는다. 운영에서 알 수 있게 로그만 남긴다
      if (!result.available && warn)
        this.logger.warn(
          `RAG_UNAVAILABLE analysis=${row.id} material=${materialCode} version=${result.embeddingVersion ?? 'none'} meshVersion=${row.embeddingVersion ?? 'none'}`,
        );
      return result;
    } catch (error) {
      // 검색 문장 실패는 savepoint로 격리하여 견적 저장을 계속할 수 있게 한다.
      if (warn)
        this.logger.warn(
          `RAG_SEARCH_FAILED analysis=${row.id} material=${materialCode} error=${error instanceof Error ? error.name : 'unknown'}`,
        );
      return {
        available: false,
        embeddingVersion: this.activeVersion,
        matches: [],
      };
    }
  }

  private async retrieve(
    tx: Tx,
    row: AnalysisRow,
    materialCode: string,
    topK: number,
  ): Promise<RagResult> {
    const version = this.activeVersion;
    const result = (
      available: boolean,
      matches: RagHistory[] = [],
    ): RagResult => ({ available, embeddingVersion: version, matches });
    const [history] = await tx
      .select({ total: count() })
      .from(printHistory)
      .where(eq(printHistory.materialCode, materialCode));
    // 실제로 같은 재질의 이력이 없을 때만 정의서 6.2의 계수 1.0을 적용한다.
    if (history?.total === 0) return result(true);
    if (
      !version ||
      row.embeddingVersion !== version ||
      !row.embedding ||
      !usableVector(row.embedding)
    )
      return result(false);
    const vector = JSON.stringify(row.embedding);
    const distance = sql<number>`${printHistory.embedding} <=> ${vector}::vector`;
    const rows = await tx
      .select({
        historyId: printHistory.id,
        similarity: sql<number>`1 - (${distance})`,
        predictedPrintSeconds: printHistory.predictedPrintSeconds,
        actualPrintSeconds: printHistory.actualPrintSeconds,
        predictedMaterialMm3: printHistory.predictedMaterialMm3,
        actualMaterialMm3: printHistory.actualMaterialMm3,
        defect: printHistory.defect,
      })
      .from(printHistory)
      .where(
        and(
          eq(printHistory.materialCode, materialCode),
          eq(printHistory.embeddingVersion, version),
          sql`${printHistory.embedding} IS NOT NULL`,
          sql`vector_dims(${printHistory.embedding}) = ${row.embedding.length}`,
          sql`vector_norm(${printHistory.embedding}) > 0`,
          sql`${printHistory.predictedPrintSeconds} > 0 AND ${printHistory.predictedMaterialMm3} > 0`,
          sql`${printHistory.actualPrintSeconds} >= 0 AND ${printHistory.actualMaterialMm3} >= 0`,
        ),
      )
      .orderBy(distance, printHistory.historyNo)
      .limit(topK);
    return result(rows.length > 0, rows);
  }
}
