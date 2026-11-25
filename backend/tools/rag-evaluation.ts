/**
 * 115 RAG 검색·보정 평가 (정의서 F2-05 6.2). 더미 출력 이력을 한 트랜잭션 안에 넣고 실제 제공자(-114)로 벡터를 만든 뒤,
 * 이력마다 누출을 막은 상태에서 실제 BE 검색(QuoteRagService.search, pgvector)과 실제 단가 엔진(calculateLine)으로
 * 보정계수를 구해 그 이력의 실측/예측 비율과 비교한다. 끝나면 롤백해 DB를 바꾸지 않는다(빈 이력 DB에서만 실행).
 *
 *   DATABASE_URL=... node -r ts-node/register tools/rag-evaluation.ts <더미 데이터 폴더> [결과 JSON]
 *
 * 누출 통제: SELF(자기 행만 제외), SAME_SHAPE(같은 형상 전부 제외), PAST_ONLY(그 이력보다 앞선 날짜만 사용).
 * 결과는 더미 데이터 기준이며 운영 정확도가 아니다.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Decimal from 'decimal.js';
import { count, eq, inArray, TransactionRollbackError } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Tx } from '../src/common/idempotency.service';
import * as schema from '../src/db/schema';
import { buildHistoryRows } from '../src/db/seed/history-file';
import { importHistory } from '../src/db/seed/import-history';
import { toSnapshot } from '../src/db/seed/import-policy';
import { policyFileSchema } from '../src/db/seed/policy-file';
import { calculateLine } from '../src/pricing/pricing-engine';
import {
  policySnapshotSchema,
  type PolicySnapshot,
} from '../src/policy/policy.schema';
import type { AnalysisRow } from '../src/quotes/quote-analysis';
import {
  createShapeEmbeddingProvider,
  QuoteRagService,
  type RagResult,
} from '../src/quotes/quote-rag.service';

const { printHistory } = schema;
type History = typeof printHistory.$inferSelect;
/** UTF-16 코드 단위 순서(인수 없는 sort()와 같은 순서) */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));

export const HOLDOUTS = ['SELF', 'SAME_SHAPE', 'PAST_ONLY'] as const;
export type Holdout = (typeof HOLDOUTS)[number];
const QUOTE_DATE = '2026-11-03';
/** pgvector는 float4로 계산하므로 직접 계산한 코사인과 이만큼은 다를 수 있다 */
const SIMILARITY_TOLERANCE = 1e-5;
const TIE = 1e-9;

/** 평가에서 이 이력을 맞힐 때 쓰면 안 되는 이력 (자기 자신 포함) */
export function leaks(mode: Holdout, target: History, row: History) {
  if (row.id === target.id) return true;
  if (mode === 'SAME_SHAPE')
    return target.shapeRef !== null && row.shapeRef === target.shapeRef;
  if (mode === 'PAST_ONLY')
    return row.printedDate.getTime() >= target.printedDate.getTime();
  return false;
}

const ratio = (actual: Decimal.Value, predicted: Decimal.Value) =>
  new Decimal(actual).div(predicted);
const usable = (v: number[] | null): v is number[] =>
  !!v && v.length > 0 && v.every(Number.isFinite) && v.some((n) => n !== 0);
function cosine(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
}

/** BE 검색 조건을 그대로 옮긴 직접 계산 (같은 재질·활성 버전·같은 차원·양의 예측값, 거리 → 이력 번호 순) */
export function bruteForceTopK(
  rows: readonly History[],
  query: number[],
  materialCode: string,
  version: string,
  topK: number,
) {
  return (
    rows
      .filter(
        (r): r is History & { embedding: number[] } =>
          r.materialCode === materialCode &&
          r.embeddingVersion === version &&
          usable(r.embedding) &&
          r.embedding.length === query.length &&
          r.predictedPrintSeconds > 0 &&
          Number(r.predictedMaterialMm3) > 0 &&
          r.actualPrintSeconds >= 0 &&
          Number(r.actualMaterialMm3) >= 0,
      )
      .map((r) => ({ row: r, similarity: cosine(r.embedding, query) }))
      // 부동소수점 반올림 차이(1e-9 이하)는 같은 거리로 보고 이력 번호 순 (BE ORDER BY distance, history_no)
      .sort((a, b) =>
        Math.abs(b.similarity - a.similarity) > TIE
          ? b.similarity - a.similarity
          : a.row.historyNo.localeCompare(b.row.historyNo),
      )
      .slice(0, topK)
  );
}

function geometryOf(features: Record<string, number>) {
  return {
    bboxXMm: features.bboxXMm!,
    bboxYMm: features.bboxYMm!,
    bboxZMm: features.bboxZMm!,
    volumeMm3: features.volumeMm3!,
    surfaceAreaMm2: features.surfaceAreaMm2!,
    overhangRatio: features.overhangRatio!,
  };
}

export type RagCase = {
  mode: Holdout;
  historyNo: string;
  materialCode: string;
  defect: boolean;
  available: boolean;
  matchedHistoryNos: string[];
  /** top-k에 든 불량 이력 (운영자 "유사 형상 불량 이력 있음") */
  defectCount: number;
  /** top-k에 든 정상 이력 중 유사도 0 이하라 계수에서 빠진 것 */
  nonPositiveCount: number;
  /** 단가 엔진이 실제로 계수에 쓴 이력 (불량 아님·유사도 > 0 = `excluded`가 아닌 것) */
  usedCount: number;
  timeTarget: number;
  materialTarget: number;
  timeFactor: number;
  materialFactor: number;
  materialMeanTime: number | null;
  materialMeanMaterial: number | null;
  boundary: boolean;
  predictedPrintSeconds: number;
  actualPrintSeconds: number;
  predictedMaterialMm3: number;
  actualMaterialMm3: number;
  top1Similarity: number | null;
  meanSimilarity: number | null;
  rankMatchesBruteForce: boolean;
  similarityMatchesBruteForce: boolean;
};

const round = (v: number | null, digits = 4) =>
  v === null || !Number.isFinite(v) ? null : Number(v.toFixed(digits));
const mean = (values: number[]) =>
  values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;

/** 한 누출 통제 방식의 요약. 오차는 실측/예측 비율에 대한 평균 절대 오차 */
export function summarize(cases: readonly RagCase[]) {
  const mae = (pick: (c: RagCase) => [number, number] | null) => {
    const pairs = cases.map(pick).filter((p) => p !== null);
    return round(mean(pairs.map(([a, b]) => Math.abs(a - b))));
  };
  const absolute = (factor: (c: RagCase) => [number, number]) => ({
    timeMinutes: round(
      mean(
        cases.map(
          (c) =>
            Math.abs(
              c.predictedPrintSeconds * factor(c)[0] - c.actualPrintSeconds,
            ) / 60,
        ),
      ),
      3,
    ),
    materialMl: round(
      mean(
        cases.map(
          (c) =>
            Math.abs(
              c.predictedMaterialMm3 * factor(c)[1] - c.actualMaterialMm3,
            ) / 1000,
        ),
      ),
      3,
    ),
  });
  const sims = cases.flatMap((c) => (c.top1Similarity === null ? [] : [c]));
  const factorOne = {
    time: mae((c) => [1, c.timeTarget]),
    material: mae((c) => [1, c.materialTarget]),
  };
  const rag = {
    time: mae((c) => [c.timeFactor, c.timeTarget]),
    material: mae((c) => [c.materialFactor, c.materialTarget]),
  };
  const better = (before: number | null, after: number | null) =>
    before && after !== null
      ? round(((before - after) / before) * 100, 1)
      : null;
  return {
    targets: cases.length,
    unavailable: cases.filter((c) => !c.available).length,
    noSameMaterialHistory: cases.filter(
      (c) => c.available && c.matchedHistoryNos.length === 0,
    ).length,
    // 후보는 있지만 쓸 이력이 없어 계수 1.0: 모두 불량 / 그 밖(유사도 0 이하가 섞임)
    defaultFactorAllDefect: cases.filter(
      (c) =>
        c.matchedHistoryNos.length > 0 &&
        c.defectCount === c.matchedHistoryNos.length,
    ).length,
    defaultFactorNoPositive: cases.filter(
      (c) =>
        c.matchedHistoryNos.length > 0 &&
        c.usedCount === 0 &&
        c.defectCount < c.matchedHistoryNos.length,
    ).length,
    boundary: cases.filter((c) => c.boundary).length,
    defectShown: cases.filter((c) => c.defectCount > 0).length,
    nonPositiveShown: cases.filter((c) => c.nonPositiveCount > 0).length,
    meanUsedMatches: round(mean(cases.map((c) => c.usedCount)), 2),
    meanTop1Similarity: round(mean(sims.map((c) => c.top1Similarity!)), 3),
    meanSimilarity: round(mean(sims.map((c) => c.meanSimilarity!)), 3),
    rankDiffersFromBruteForce: cases.filter((c) => !c.rankMatchesBruteForce)
      .length,
    similarityDiffersFromBruteForce: cases.filter(
      (c) => !c.similarityMatchesBruteForce,
    ).length,
    mae: {
      factorOne,
      materialMean: {
        time: mae((c) =>
          c.materialMeanTime === null
            ? null
            : [c.materialMeanTime, c.timeTarget],
        ),
        material: mae((c) =>
          c.materialMeanMaterial === null
            ? null
            : [c.materialMeanMaterial, c.materialTarget],
        ),
      },
      rag,
    },
    improvementPercent: {
      time: better(factorOne.time, rag.time),
      material: better(factorOne.material, rag.material),
    },
    absoluteError: {
      factorOne: absolute(() => [1, 1]),
      rag: absolute((c) => [c.timeFactor, c.materialFactor]),
    },
  };
}

/**
 * 누출 이력을 savepoint 안에서 지우고 실제 검색을 한 뒤 되돌린다. 검색 결과가 없으면 평가를 멈춘다
 */
async function searchWithout(
  tx: Tx,
  rag: QuoteRagService,
  t: Pick<History, 'historyNo' | 'embeddingVersion' | 'materialCode'> & {
    embedding: number[];
  },
  removed: string[],
  topK: number,
): Promise<RagResult> {
  let search: RagResult | null = null;
  try {
    await tx.transaction(async (sp) => {
      await sp.delete(printHistory).where(inArray(printHistory.id, removed));
      search = await rag.search(
        sp,
        {
          embedding: t.embedding,
          embeddingVersion: t.embeddingVersion,
        } as AnalysisRow,
        t.materialCode,
        topK,
      );
      sp.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
  const result = search as RagResult | null;
  if (!result) throw new Error(`검색 결과 없음: ${t.historyNo}`);
  return result;
}

/** 맞힌 이력 중 누출(지운 이력·없는 이력)과 격리 위반(다른 재질·다른 임베딩 버전) 수 */
function matchFaults(
  matched: (History | undefined)[],
  removed: string[],
  materialCode: string,
  version: string,
) {
  let leaked = 0;
  let isolation = 0;
  for (const m of matched) {
    if (!m || removed.includes(m.id)) leaked++;
    else if (m.materialCode !== materialCode || m.embeddingVersion !== version)
      isolation++;
  }
  return { leaked, isolation };
}

/** 실제 검색 유사도가 전수 계산과 개수·값(허용 오차 안)이 같은지 */
function sameSimilarities(expected: { similarity: number }[], sims: number[]) {
  return (
    expected.length === sims.length &&
    expected.every(
      (e, i) => Math.abs(e.similarity - sims[i]!) <= SIMILARITY_TOLERANCE,
    )
  );
}

/**
 * tx 안의 이력(벡터 포함)으로 평가한다. 각 사례는 savepoint 안에서 누출 이력을 지우고 실제 검색을 한 뒤 되돌린다.
 * 벡터가 있는 이력을 모두 맞히고, 요약은 정상(불량 아님) 이력 기준이다(불량 포함 오차는 114 비교용으로 따로).
 * 같은 재질 평균은 같은 누출 통제를 거친 정상 이력의 단순 평균
 */
export async function evaluateRag(
  tx: Tx,
  rag: QuoteRagService,
  policy: PolicySnapshot,
  holdouts: readonly Holdout[] = HOLDOUTS,
) {
  const version = rag.activeVersion;
  if (!version) throw new Error('활성 임베딩 버전이 없습니다');
  const topK = policy.settings.RAG.top_k;
  const rows = await tx.select().from(printHistory);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const targets = rows
    .filter(
      (
        r,
      ): r is History & {
        features: Record<string, number>;
        embedding: number[];
      } =>
        r.features !== null &&
        r.embeddingVersion === version &&
        usable(r.embedding),
    )
    .sort((a, b) => a.historyNo.localeCompare(b.historyNo));
  const cases: RagCase[] = [];
  let leakedMatches = 0;
  let isolationViolations = 0;
  for (const mode of holdouts) {
    for (const t of targets) {
      const remaining = rows.filter((r) => !leaks(mode, t, r));
      const removed = rows.filter((r) => leaks(mode, t, r)).map((r) => r.id);
      const result = await searchWithout(tx, rag, t, removed, topK);
      const line = calculateLine(policy, QUOTE_DATE, {
        itemNo: 1,
        geometry: geometryOf(t.features),
        materialCode: t.materialCode,
        quantity: 1,
        finishCodes: [],
        dfmVerdict: 'PASS',
        ragMatches: result.matches,
      });
      const matched = result.matches.map((m) => byId.get(m.historyId));
      const faults = matchFaults(matched, removed, t.materialCode, version);
      leakedMatches += faults.leaked;
      isolationViolations += faults.isolation;
      const expected = bruteForceTopK(
        remaining,
        t.embedding,
        t.materialCode,
        version,
        topK,
      );
      const peers = remaining.filter(
        (r) => r.materialCode === t.materialCode && !r.defect,
      );
      const sims = result.matches.map((m) => Number(m.similarity));
      cases.push({
        mode,
        historyNo: t.historyNo,
        materialCode: t.materialCode,
        defect: t.defect,
        available: result.available,
        matchedHistoryNos: matched.map((m) => m?.historyNo ?? '?'),
        defectCount: matched.filter((m) => m?.defect).length,
        nonPositiveCount: result.matches.filter(
          (m, i) => !matched[i]?.defect && Number(m.similarity) <= 0,
        ).length,
        usedCount: line.rag.matches.filter((m) => !m.excluded).length,
        timeTarget: ratio(
          t.actualPrintSeconds,
          t.predictedPrintSeconds,
        ).toNumber(),
        materialTarget: ratio(
          t.actualMaterialMm3,
          t.predictedMaterialMm3,
        ).toNumber(),
        timeFactor: line.rag.timeFactor,
        materialFactor: line.rag.materialFactor,
        materialMeanTime: mean(
          peers.map((r) =>
            ratio(r.actualPrintSeconds, r.predictedPrintSeconds).toNumber(),
          ),
        ),
        materialMeanMaterial: mean(
          peers.map((r) =>
            ratio(r.actualMaterialMm3, r.predictedMaterialMm3).toNumber(),
          ),
        ),
        boundary: line.rag.boundary,
        predictedPrintSeconds: t.predictedPrintSeconds,
        actualPrintSeconds: t.actualPrintSeconds,
        predictedMaterialMm3: Number(t.predictedMaterialMm3),
        actualMaterialMm3: Number(t.actualMaterialMm3),
        top1Similarity: sims[0] ?? null,
        meanSimilarity: mean(sims),
        rankMatchesBruteForce:
          expected.map((e) => e.row.id).join() ===
          result.matches.map((m) => m.historyId).join(),
        similarityMatchesBruteForce: sameSimilarities(expected, sims),
      });
    }
  }
  return {
    embeddingVersion: version,
    policyVersion: policy.version,
    topK,
    clamp: [policy.settings.RAG.clamp_min, policy.settings.RAG.clamp_max],
    dataset: {
      historyRows: rows.length,
      withVector: rows.filter((r) => usable(r.embedding)).length,
      withoutFeatures: rows.filter((r) => !r.features).length,
      defectRows: rows.filter((r) => r.defect).length,
      targets: targets.filter((r) => !r.defect).length,
      defectTargets: targets.filter((r) => r.defect).length,
      materials: Object.fromEntries(
        [...new Set(rows.map((r) => r.materialCode))]
          .sort(byCodeUnit)
          .map((code) => [
            code,
            rows.filter((r) => r.materialCode === code).length,
          ]),
      ),
    },
    leakedMatches,
    isolationViolations,
    modes: Object.fromEntries(
      holdouts.map((mode) => [
        mode,
        summarize(cases.filter((c) => c.mode === mode && !c.defect)),
      ]),
    ),
    /** 불량 이력도 맞힌 오차 (114 오프라인 평가와 같은 대상) */
    includingDefectTargets: Object.fromEntries(
      holdouts.map((mode) => [
        mode,
        summarize(cases.filter((c) => c.mode === mode)).mae,
      ]),
    ),
    cases,
  };
}

/** 114 오프라인(Python) leave-one-out 결과. 같은 규칙을 실제 BE 경로로 다시 계산해 비교한다 */
const OFFLINE_114 = {
  source: 'docs/ai/114-rag-leave-one-out.json',
  SELF: { time: 0.0429, material: 0.0363 },
  SAME_SHAPE: { time: 0.0445, material: 0.0386 },
};

async function main() {
  const [dir, outArg] = process.argv.slice(2);
  if (!dir || !process.env.DATABASE_URL) {
    console.error(
      '사용법: DATABASE_URL=... node -r ts-node/register tools/rag-evaluation.ts <더미 데이터 폴더> [결과 JSON]',
    );
    process.exitCode = 2;
    return;
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  const rag = new QuoteRagService(db, createShapeEmbeddingProvider());
  const policy = policySnapshotSchema.parse(
    toSnapshot(
      policyFileSchema.parse(
        JSON.parse(readFileSync(join(dir, 'pricing_policy.json'), 'utf-8')),
      ),
    ),
  );
  // 트랜잭션 콜백 안에서 채운다(콜백 밖에서는 null로 좁혀지지 않게 객체에 둔다)
  const evaluated: { report: Awaited<ReturnType<typeof evaluateRag>> | null } =
    { report: null };
  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx.select({ n: count() }).from(printHistory);
      if (existing && existing.n > 0)
        throw new Error('출력 이력이 있는 DB입니다. 빈 시험 DB에서 실행하세요');
      await importHistory(
        tx,
        buildHistoryRows(
          readFileSync(join(dir, 'print_history_dummy.csv'), 'utf-8'),
          readFileSync(join(dir, 'shapes_metadata.csv'), 'utf-8'),
        ),
      );
      for (const row of await tx.select().from(printHistory)) {
        if (!row.features) continue;
        const embedding = await rag.createEmbedding(
          row.features,
          AbortSignal.timeout(30_000),
        );
        if (embedding)
          await tx
            .update(printHistory)
            .set({
              embedding: embedding.vector,
              embeddingVersion: embedding.embeddingVersion,
            })
            .where(eq(printHistory.id, row.id));
      }
      evaluated.report = await evaluateRag(tx, rag, policy);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  } finally {
    await pool.end();
  }
  const done = evaluated.report;
  if (!done) throw new Error('평가 결과가 없습니다');
  const { cases, ...summary } = done;
  const out = resolve(
    outArg ??
      join(
        __dirname,
        '../../tmp',
        `rag-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      ),
  );
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        suite: '115-rag-evaluation-v1',
        scope:
          'Dummy print history through the real BE search (pgvector) and pricing engine; not production accuracy',
        ...summary,
        offline114: OFFLINE_114,
        // 사례별 값은 조사용. 운영 근거가 아니다
        defectCases: cases
          .filter(
            (c) => c.mode === 'SAME_SHAPE' && !c.defect && c.defectCount > 0,
          )
          .map((c) => ({
            historyNo: c.historyNo,
            matched: c.matchedHistoryNos,
            defects: c.defectCount,
          })),
        // 후보가 모두 유사도 0 이하·불량이라 계수 1.0이 된 사례
        noUsableCases: cases
          .filter(
            (c) =>
              !c.defect && c.matchedHistoryNos.length > 0 && c.usedCount === 0,
          )
          .map((c) => ({
            mode: c.mode,
            historyNo: c.historyNo,
            matched: c.matchedHistoryNos,
          })),
        boundaryCases: cases
          .filter((c) => c.boundary)
          .map((c) => ({
            mode: c.mode,
            historyNo: c.historyNo,
            timeFactor: c.timeFactor,
            materialFactor: c.materialFactor,
          })),
      },
      null,
      2,
    ) + '\n',
    'utf-8',
  );
  console.table(
    Object.fromEntries(
      Object.entries(summary.modes).map(([mode, m]) => [
        mode,
        {
          targets: m.targets,
          'MAE time 1.0→RAG': `${m.mae.factorOne.time}→${m.mae.rag.time}`,
          'MAE material 1.0→RAG': `${m.mae.factorOne.material}→${m.mae.rag.material}`,
          boundary: m.boundary,
          defectShown: m.defectShown,
          rankDiff: m.rankDiffersFromBruteForce,
        },
      ]),
    ),
  );
  console.log(`결과 파일: ${out}`);
}

if (require.main === module) {
  void main();
}
