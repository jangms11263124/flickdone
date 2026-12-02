import { count } from 'drizzle-orm';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { calculateLine, type RagHistory } from '../src/pricing/pricing-engine';
import type { AnalysisRow } from '../src/quotes/quote-analysis';
import {
  QuoteRagService,
  ShapeEmbeddingProvider,
} from '../src/quotes/quote-rag.service';
import { bruteForceTopK, evaluateRag } from '../tools/rag-evaluation';
import { FakeEmbedding } from './support/fake-embedding';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

/**
 * S15P31D110-115 RAG 검색·보정 근거 검증 (정의서 F2-05 6.2). 실제 PostgreSQL + pgvector 검색과 실제 단가 엔진.
 * 견적 흐름 전체(저장·검토 사유·운영자 화면)는 quote-calculation·review-tasks e2e가 확인한다. 여기서는
 * 검색 결과가 직접 계산한 코사인 순위와 같은지, 불량·경계·이력 없음이 계수에 어떻게 반영되는지, 평가 도구의 누출 통제를 본다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const VERSION = 'rag-115-test';
type History = typeof s.printHistory.$inferSelect;
const FEATURES = {
  bboxXMm: 20,
  bboxYMm: 20,
  bboxZMm: 20,
  volumeMm3: 8000,
  surfaceAreaMm2: 2400,
  overhangRatio: 0,
};

/** 결정적 난수 (mulberry32) */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0; // 32비트로 감싼다(부호 없음, 이후 비트 연산 결과는 | 0과 같음)
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describeIfDb('RAG 검색·보정 근거 검증 115 (e2e)', () => {
  const embedding = new FakeEmbedding(VERSION, [1, 0]);
  let harness: OrderAuthHarness;
  let rag: QuoteRagService;
  let seq = 0;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(embedding),
    );
    rag = harness.app.get(QuoteRagService);
  }, 60_000);
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    embedding.reset();
    await harness.db.delete(s.ragMatches);
    await harness.db.delete(s.printHistory);
  });

  const insert = async (
    values: Partial<typeof s.printHistory.$inferInsert> = {},
  ): Promise<History> => {
    const [row] = await harness.db
      .insert(s.printHistory)
      .values({
        id: uuidv7(),
        historyNo: `PH-${String(++seq).padStart(4, '0')}`,
        printedDate: new Date('2026-03-01T00:00:00Z'),
        shapeRef: 'SHP-001',
        materialCode: 'CLEAR',
        layerHeightMm: '0.10',
        quantity: 1,
        predictedPrintSeconds: 10_000,
        actualPrintSeconds: 10_000,
        predictedMaterialMm3: '10000.000',
        actualMaterialMm3: '10000.000',
        features: FEATURES,
        embedding: [1, 0],
        embeddingVersion: VERSION,
        ...values,
      })
      .returning();
    return row!;
  };
  const search = (vector: number[], topK = 5, materialCode = 'CLEAR') =>
    harness.db.transaction((tx) =>
      rag.search(
        tx,
        { embedding: vector, embeddingVersion: VERSION } as AnalysisRow,
        materialCode,
        topK,
      ),
    );
  const line = (ragMatches: RagHistory[]) =>
    calculateLine(samplePricingPolicy, '2026-11-03', {
      itemNo: 1,
      geometry: FEATURES,
      materialCode: 'CLEAR',
      quantity: 1,
      finishCodes: [],
      dfmVerdict: 'PASS',
      ragMatches,
    });
  const all = () => harness.db.select().from(s.printHistory);

  it('검색 결과는 같은 재질·활성 버전·같은 차원·양의 예측값 이력만, 직접 계산한 코사인 순위(같으면 이력 번호 순)와 같다', async () => {
    const next = random(115);
    const vector = () => Array.from({ length: 8 }, () => next() * 2 - 1);
    const query = vector();
    for (let i = 0; i < 30; i++) await insert({ embedding: vector() });
    // 질의와 방향이 같은 두 이력: 유사도 1로 같으므로 이력 번호 순
    const tieA = await insert({ embedding: query.map((v) => v * 0.5) });
    const tieB = await insert({ embedding: query.map((v) => v * 2) });
    const distractors = await Promise.all([
      insert({ embedding: query, materialCode: 'STD_GREY' }),
      insert({ embedding: query, embeddingVersion: 'old-version' }),
      insert({ embedding: query.slice(0, 4) }),
      insert({ embedding: Array.from({ length: 8 }, () => 0) }),
      insert({ embedding: query, predictedPrintSeconds: 0 }),
      insert({ embedding: query, actualPrintSeconds: -1 }),
      insert({ embedding: null, embeddingVersion: null }),
    ]);
    const rows = await all();
    for (const topK of [5, 12]) {
      const result = await search(query, topK);
      const expected = bruteForceTopK(rows, query, 'CLEAR', VERSION, topK);
      expect(result.available).toBe(true);
      expect(result.matches).toHaveLength(topK);
      expect(result.matches.map((m) => m.historyId)).toEqual(
        expected.map((e) => e.row.id),
      );
      result.matches.forEach((m, i) =>
        expect(Number(m.similarity)).toBeCloseTo(expected[i]!.similarity, 5),
      );
      expect(result.matches.slice(0, 2).map((m) => m.historyId)).toEqual([
        tieA.id,
        tieB.id,
      ]);
      const ids = new Set(result.matches.map((m) => m.historyId));
      for (const d of distractors) expect(ids.has(d.id)).toBe(false);
    }
  });

  it('불량 이력은 상위 k 자리에 남아 운영자 근거로 표시되고 계수에서만 빠진다 (더 먼 정상 이력으로 채우지 않음)', async () => {
    for (let i = 0; i < 5; i++)
      await insert({ defect: true, actualPrintSeconds: 30_000 });
    const far = await insert({ embedding: [1, 1], actualPrintSeconds: 12_000 });
    const top5 = line((await search([1, 0])).matches).rag;
    expect(top5.matches).toHaveLength(5);
    expect(top5.matches.every((m) => m.excluded)).toBe(true);
    expect(top5).toMatchObject({
      timeFactorRaw: null,
      timeFactor: 1,
      materialFactor: 1,
      boundary: false,
    });
    // top-k를 늘리면 그 정상 이력만으로 계산한다
    const top6 = line((await search([1, 0], 6)).matches).rag;
    expect(top6.matches.find((m) => m.historyId === far.id)?.excluded).toBe(
      false,
    );
    expect(top6.timeFactor).toBe(1.2);
  });

  it('유사도가 0 이하인 정상 이력은 top-k에 남아 제외로 표시되고 계수에 쓰이지 않는다 (모두 그러면 계수 1.0)', async () => {
    // 표준화한 형상 벡터라 코사인이 음수일 수 있다(115 PAST_ONLY에서 자주 생김)
    const negative = await insert({
      embedding: [-1, 0.2],
      actualPrintSeconds: 30_000,
    });
    const zero = await insert({
      embedding: [0, 1],
      actualPrintSeconds: 30_000,
    });
    const onlyNonPositive = line((await search([1, 0])).matches).rag;
    expect(onlyNonPositive.matches.map((m) => m.historyId)).toEqual([
      zero.id,
      negative.id,
    ]);
    expect(onlyNonPositive.matches.every((m) => m.excluded)).toBe(true);
    expect(onlyNonPositive).toMatchObject({
      timeFactorRaw: null,
      timeFactor: 1,
      materialFactor: 1,
      boundary: false,
    });
    const positive = await insert({
      embedding: [1, 1],
      actualPrintSeconds: 12_000,
    });
    const mixed = line((await search([1, 0])).matches).rag;
    expect(
      mixed.matches.find((m) => m.historyId === positive.id)?.excluded,
    ).toBe(false);
    expect(mixed.matches.filter((m) => m.excluded)).toHaveLength(2);
    expect(mixed.timeFactor).toBe(1.2);
  });

  it.each([
    ['시간 원값 1.5', 15_000, '10000.000', [1.5, 1], true],
    ['시간 원값 1.4999', 14_999, '10000.000', [1.4999, 1], false],
    ['시간 원값 2.0은 1.5로 자름', 20_000, '10000.000', [1.5, 1], true],
    ['재료 원값 0.7999는 0.8로 자름', 10_000, '7999.000', [1, 0.8], true],
    ['재료 원값 0.8001', 10_000, '8001.000', [1, 0.8001], false],
  ] as const)(
    '%s: 시간·재료 중 하나라도 경계면 boundary(검토 사유는 아님)',
    async (_, actualPrintSeconds, actualMaterialMm3, factors, boundary) => {
      await insert({ actualPrintSeconds, actualMaterialMm3 });
      await insert({ actualPrintSeconds, actualMaterialMm3 });
      const result = line((await search([1, 0])).matches);
      expect([result.rag.timeFactor, result.rag.materialFactor]).toEqual(
        factors,
      );
      expect(result.rag.boundary).toBe(boundary);
      // 경계여도 자른 계수로 금액을 내고 검토로 보내지 않는다 (2026-11-19 결정)
      expect(result.reviewReasons).toEqual([]);
    },
  );

  it('같은 재질 이력이 없으면 검색 가능·계수 1.0이고, 있는데 벡터가 없으면 검색 불가로 구분한다', async () => {
    await insert({ materialCode: 'STD_GREY' });
    const none = await search([1, 0]);
    expect(none).toMatchObject({ available: true, matches: [] });
    expect(line(none.matches).rag).toMatchObject({
      timeFactor: 1,
      materialFactor: 1,
      boundary: false,
    });
    await insert({ embedding: null, embeddingVersion: null });
    await expect(search([1, 0])).resolves.toMatchObject({
      available: false,
      matches: [],
    });
  });

  it('평가 도구는 사례마다 누출 이력을 지우고 검색한 뒤 되돌리며, 같은 형상·이후 날짜 이력을 쓰지 않는다', async () => {
    const shapes = { 'SHP-A': [1, 0], 'SHP-B': [0.8, 0.6], 'SHP-C': [0, 1] };
    for (const [shapeRef, vector] of Object.entries(shapes))
      for (const day of ['2026-03-01', '2026-03-05', '2026-03-09'])
        await insert({
          shapeRef,
          embedding: vector,
          printedDate: new Date(`${day}T00:00:00Z`),
          actualPrintSeconds: 10_000 + Math.round(vector[0]! * 2000),
        });
    await insert({ shapeRef: 'SHP-A', defect: true, actualPrintSeconds: 1 });
    const before = await all();
    const report = await harness.db.transaction((tx) =>
      evaluateRag(tx, rag, samplePricingPolicy),
    );
    const after = await all();
    expect(after).toHaveLength(before.length);
    expect(after.map((r) => r.embedding).sort()).toEqual(
      before.map((r) => r.embedding).sort(),
    );
    const byNo = new Map(before.map((r) => [r.historyNo, r]));
    expect(report.leakedMatches).toBe(0);
    expect(report.isolationViolations).toBe(0);
    for (const c of report.cases) {
      const target = byNo.get(c.historyNo)!;
      const matched = c.matchedHistoryNos.map((no) => byNo.get(no)!);
      expect(c.rankMatchesBruteForce).toBe(true);
      expect(matched).not.toContain(target);
      if (c.mode === 'SAME_SHAPE')
        expect(matched.every((m) => m.shapeRef !== target.shapeRef)).toBe(true);
      if (c.mode === 'PAST_ONLY')
        expect(matched.every((m) => m.printedDate < target.printedDate)).toBe(
          true,
        );
    }
    // 같은 형상을 허용하면 유사도 1인 이력이 있고, 막으면 없다
    expect(report.modes.SELF!.meanTop1Similarity).toBe(1);
    expect(report.modes.SAME_SHAPE!.meanTop1Similarity).toBeLessThan(1);
    // 가장 이른 날짜 이력은 과거 이력이 없어 계수 1.0
    expect(report.modes.PAST_ONLY!.noSameMaterialHistory).toBe(3);
    expect(report.dataset).toMatchObject({ targets: 9, defectTargets: 1 });
    const [{ n } = { n: -1 }] = await harness.db
      .select({ n: count() })
      .from(s.ragMatches);
    expect(n).toBe(0);
  }, 30_000);
});
