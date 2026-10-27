import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { meshAnalyses, printHistory } from '../db/schema';
import type { Tx } from '../common/idempotency.service';
import type { RagHistory } from '../pricing/pricing-engine';
import type { AnalysisRow } from './quote-analysis';

/** AI114에서 활성 버전·특징 함수를 제공한다. DB에 남은 버전을 활성 버전으로 추측하지 않는다. */
export abstract class ShapeEmbeddingProvider {
  abstract readonly embeddingVersion: string | null;
  abstract embedShape(
    features: Record<string, number>,
    signal: AbortSignal,
  ): Promise<{ vector: number[]; embeddingVersion: string } | null>;
}
@Injectable()
export class UnavailableShapeEmbeddingProvider extends ShapeEmbeddingProvider {
  readonly embeddingVersion = null;
  embedShape() {
    return Promise.resolve(null);
  }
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

@Injectable()
export class QuoteRagService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly provider: ShapeEmbeddingProvider,
  ) {}

  /** AI 생성은 업무 잠금 밖에서 최대 5초. 실패는 검색 시 RAG_UNAVAILABLE로 구분한다. */
  async prepare(rows: readonly AnalysisRow[]) {
    const version = this.provider.embeddingVersion;
    if (!version) return;
    const controller = new AbortController();
    const pending = rows.filter(
      (r) => r.features && (!r.embedding || r.embeddingVersion !== version),
    );
    const work = async () => {
      while (pending.length && !controller.signal.aborted) {
        const row = pending.shift();
        if (!row?.features) continue;
        try {
          const result = await this.provider.embedShape(
            row.features,
            controller.signal,
          );
          if (
            !controller.signal.aborted &&
            result?.embeddingVersion === version &&
            usableVector(result.vector)
          ) {
            await this.db
              .update(meshAnalyses)
              .set({ embedding: result.vector, embeddingVersion: version })
              .where(
                and(
                  eq(meshAnalyses.id, row.id),
                  sql`${meshAnalyses.features} = ${JSON.stringify(row.features)}::jsonb`,
                ),
              );
          }
        } catch {
          /* 실패를 이력 없음으로 해석하지 않는다. */
        }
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
  ): Promise<RagResult> {
    try {
      return await tx.transaction((savepoint) =>
        this.retrieve(savepoint, row, materialCode, topK),
      );
    } catch {
      // 검색 문장 실패는 savepoint로 격리하여 검토 견적 저장을 계속할 수 있게 한다.
      return {
        available: false,
        embeddingVersion: this.provider.embeddingVersion,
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
    const version = this.provider.embeddingVersion;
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
