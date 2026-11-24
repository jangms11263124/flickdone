import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { asc, eq, inArray } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { buildHistoryRows } from '../src/db/seed/history-file';
import { importHistory } from '../src/db/seed/import-history';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  coverageWarning,
  embedHistory,
  embedOpenQuoteMeshes,
  historyCoverage,
  HistoryEmbeddingJob,
} from '../src/quotes/history-embedding';
import {
  QuoteRagService,
  ShapeEmbeddingProvider,
} from '../src/quotes/quote-rag.service';
import { SHAPE_EMBEDDING_VERSION } from '../src/ai/shape-embedding';
import { FakeEmbedding } from './support/fake-embedding';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { measured, quoteFixture } from './support/quote-calculation.fixture';

/**
 * -187 동작표: 더미 출력 이력 가져오기(4~9)와 이력 벡터 만들기·백필·매일 복구(10~20). 스크립트는 실제로 실행해 종료 코드를 본다.
 * CSV 읽기·검사(1~3·8)는 src/db/seed/history-file.spec.ts. 실제 AI 제공자가 없어 가짜 제공자로 확인한다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const VERSION = 'history-v1';
const VECTOR = [0.6, 0.8];
type QuoteStatus = (typeof s.quotes.$inferSelect)['status'];

const HEADER =
  'history_id,printed_date,shape_id,material_code,layer_height_mm,quantity,predicted_print_min,actual_print_min,predicted_material_ml,actual_material_ml,defect,defect_type,reprinted';
const SHAPES = [
  'shape_id,bbox_x_mm,bbox_y_mm,bbox_z_mm,volume_cm3,surface_area_cm2,overhang_ratio',
  'SHP-019,10.0,10.0,5.0,0.393,3.927,0.0',
  'SHP-091,40.0,40.0,40.0,9.062,90.872,0.145',
].join('\n');
const line = (no: number, actualMin = '17.1', shape = 'SHP-019') =>
  `PH-${String(no).padStart(4, '0')},2026-03-02,${shape},CLEAR,0.1,1,17.2,${actualMin},0.6,0.68,0,,0`;

/** 문자열·null 배열을 순서와 상관없이 비교하려고 정렬한다 */
const sorted = (values: readonly (string | null)[]) =>
  values.toSorted((a, b) => String(a).localeCompare(String(b)));
const NEVER = new Promise<null>(() => undefined);

async function until(check: () => boolean) {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** 테스트 DB(DATABASE_URL)를 그대로 넘겨 실제 스크립트를 돌린다. 기본 제공자는 지금 코드의 것 */
function runScript(
  script: string,
  ...args: string[]
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['-r', 'ts-node/register', script, ...args],
      {
        cwd: join(__dirname, '..'),
        env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' },
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code ?? 1) : 0,
          out: `${stdout}${stderr}`,
        }),
    );
  });
}

describeIfDb('출력 이력 가져오기·벡터 (e2e)', () => {
  const embedding = new FakeEmbedding(VERSION, VECTOR);
  let harness: OrderAuthHarness;
  let rag: QuoteRagService;
  let job: HistoryEmbeddingJob;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(embedding),
    );
    rag = harness.app.get(QuoteRagService);
    job = harness.app.get(HistoryEmbeddingJob);
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  }, 60_000);
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    embedding.reset();
    await harness.db.delete(s.rateLimitCounters);
    await harness.db.delete(s.aiCallLogs);
    await harness.db.delete(s.ragMatches);
    await harness.db.delete(s.printHistory);
  });
  afterEach(() => jest.restoreAllMocks());

  const importCsv = (lines: string[], shapes = SHAPES) =>
    harness.db.transaction((tx) =>
      importHistory(
        tx,
        buildHistoryRows([HEADER, ...lines].join('\n'), shapes),
      ),
    );
  const history = () =>
    harness.db
      .select()
      .from(s.printHistory)
      .orderBy(asc(s.printHistory.historyNo));
  const setVector = (historyNo: string, version: string | null = VERSION) =>
    harness.db
      .update(s.printHistory)
      .set({ embedding: [1, 0], embeddingVersion: version })
      .where(eq(s.printHistory.historyNo, historyNo));
  const embedLogs = () =>
    harness.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.kind, 'EMBED'));

  describe('가져오기', () => {
    it('처음 넣으면 모두 추가하고 바꾼 단위·특징값을 저장한다 (1~3)', async () => {
      await expect(
        importCsv([line(1), line(2, '18.0', 'SHP-091')]),
      ).resolves.toEqual({
        inserted: 2,
        updated: 0,
        unchanged: 0,
        untouched: 0,
      });
      const [first] = await history();
      expect(first).toMatchObject({
        historyNo: 'PH-0001',
        shapeRef: 'SHP-019',
        layerHeightMm: '0.10',
        predictedPrintSeconds: 1032,
        actualPrintSeconds: 1026,
        predictedMaterialMm3: '600.000',
        actualMaterialMm3: '680.000',
        defect: false,
        defectType: null,
        embedding: null,
        features: {
          bboxXMm: 10,
          bboxYMm: 10,
          bboxZMm: 5,
          volumeMm3: 393,
          surfaceAreaMm2: 392.7,
          overhangRatio: 0,
        },
      });
      expect(first?.printedDate.toISOString()).toBe('2026-03-02T00:00:00.000Z');
    });

    it('같은 파일을 다시 넣으면 아무것도 쓰지 않고, 만들어 둔 벡터를 지킨다 (4)', async () => {
      await importCsv([line(1), line(2)]);
      await setVector('PH-0001');
      await expect(importCsv([line(1), line(2)])).resolves.toEqual({
        inserted: 0,
        updated: 0,
        unchanged: 2,
        untouched: 0,
      });
      expect((await history())[0]).toMatchObject({
        embedding: [1, 0],
        embeddingVersion: VERSION,
      });
    });

    it('값만 바뀐 행은 고치고 벡터는 그대로 둔다 (5)', async () => {
      await importCsv([line(1), line(2)]);
      await setVector('PH-0001');
      await expect(
        importCsv([line(1, '18.0'), line(2)]),
      ).resolves.toMatchObject({ updated: 1, unchanged: 1 });
      expect((await history())[0]).toMatchObject({
        actualPrintSeconds: 1080,
        embedding: [1, 0],
        embeddingVersion: VERSION,
      });
    });

    it('특징값이 바뀐 행은 벡터·버전을 지워 다시 만들게 한다 (6)', async () => {
      await importCsv([line(1), line(2, '17.1', 'SHP-091')]);
      await setVector('PH-0001');
      await setVector('PH-0002');
      const changed = SHAPES.replace('SHP-019,10.0', 'SHP-019,12.0');
      await expect(
        importCsv([line(1), line(2, '17.1', 'SHP-091')], changed),
      ).resolves.toMatchObject({ updated: 1, unchanged: 1 });
      const [first, second] = await history();
      expect(first).toMatchObject({ embedding: null, embeddingVersion: null });
      expect(first?.features).toMatchObject({ bboxXMm: 12 });
      expect(second).toMatchObject({
        embedding: [1, 0],
        embeddingVersion: VERSION,
      });
    });

    it('파일에 없는 DB 이력은 지우지 않고 개수만 알려 준다 (7)', async () => {
      await importCsv([line(1), line(2)]);
      await expect(importCsv([line(1)])).resolves.toMatchObject({
        unchanged: 1,
        untouched: 1,
      });
      expect(await history()).toHaveLength(2);
    });
  });

  describe('이력 벡터 만들기', () => {
    it('활성 버전 벡터가 없는 이력만 만들어 저장하고 호출마다 EMBED 기록을 남긴다 (10·12)', async () => {
      await importCsv([line(1), line(2), line(3)]);
      await setVector('PH-0002', 'old-v0');
      await setVector('PH-0003');
      await expect(embedHistory(harness.db, rag)).resolves.toEqual({
        embedded: 2,
        failed: 0,
        left: 0,
      });
      expect(embedding.embedShape).toHaveBeenCalledTimes(2);
      const rows = await history();
      expect(rows.map((r) => [r.embedding, r.embeddingVersion])).toEqual([
        [VECTOR, VERSION],
        [VECTOR, VERSION],
        [[1, 0], VERSION],
      ]);
      const logs = await embedLogs();
      expect(sorted(logs.map((l) => l.printHistoryId))).toEqual(
        sorted(rows.slice(0, 2).map((r) => r.id)),
      );
      for (const log of logs) {
        expect(log).toMatchObject({
          embeddingVersion: VERSION,
          error: null,
          meshAnalysisId: null,
          quoteId: null,
        });
        expect(log.latencyMs).toBeGreaterThanOrEqual(0);
        expect(JSON.parse(log.inputText ?? '')).toMatchObject({ bboxXMm: 10 });
      }
    });

    it('제공자 실패·다른 버전 응답은 저장하지 않고 실패로 센다 (13)', async () => {
      await importCsv([line(1), line(2), line(3)]);
      embedding.embedShape
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ vector: VECTOR, embeddingVersion: 'other' });
      await expect(embedHistory(harness.db, rag)).resolves.toEqual({
        embedded: 1,
        failed: 2,
        left: 0,
      });
      expect((await history()).map((r) => r.embeddingVersion)).toEqual([
        null,
        null,
        VERSION,
      ]);
      expect(sorted((await embedLogs()).map((l) => l.error))).toEqual([
        'EMBED_FAILED',
        'EMBED_FAILED',
        null,
      ]);
    });

    it('연속 3번 실패하면 남은 이력은 다음 회차로 미룬다 (중간에 성공하면 다시 센다)', async () => {
      await importCsv([1, 2, 3, 4, 5, 6, 7].map((n) => line(n)));
      embedding.embedShape
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ vector: VECTOR, embeddingVersion: VERSION })
        .mockResolvedValue(null);
      await expect(embedHistory(harness.db, rag)).resolves.toEqual({
        embedded: 1,
        failed: 5,
        left: 1,
      });
      expect(embedding.embedShape).toHaveBeenCalledTimes(6);
    });

    it('그사이 특징값이 바뀐 이력에는 저장하지 않는다 (11)', async () => {
      await importCsv([line(1)]);
      embedding.embedShape.mockImplementationOnce(async () => {
        await harness.db
          .update(s.printHistory)
          .set({ features: { bboxXMm: 99 } })
          .where(eq(s.printHistory.historyNo, 'PH-0001'));
        return { vector: VECTOR, embeddingVersion: VERSION };
      });
      await expect(embedHistory(harness.db, rag)).resolves.toEqual({
        embedded: 0,
        failed: 0,
        left: 0,
      });
      expect((await history())[0]?.embedding).toBeNull();
    });

    it('그사이 다른 쪽이 활성 버전으로 채운 이력은 덮어쓰지 않는다 (11)', async () => {
      await importCsv([line(1)]);
      embedding.embedShape.mockImplementationOnce(async () => {
        await setVector('PH-0001');
        return { vector: VECTOR, embeddingVersion: VERSION };
      });
      await expect(embedHistory(harness.db, rag)).resolves.toMatchObject({
        embedded: 0,
        failed: 0,
      });
      expect((await history())[0]?.embedding).toEqual([1, 0]);
    });

    it('활성 버전이 없으면 제공자를 부르지 않는다 (18)', async () => {
      await importCsv([line(1)]);
      embedding.embeddingVersion = null;
      await expect(embedHistory(harness.db, rag)).resolves.toBeNull();
      await expect(embedOpenQuoteMeshes(harness.db, rag)).resolves.toBeNull();
      expect(embedding.embedShape).not.toHaveBeenCalled();
    });
  });

  describe('매일 복구·경고', () => {
    it('제공자가 없으면 출력 이력을 RAG에 쓸 수 없다는 경고를 남긴다 (17)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await importCsv([line(1), line(2)]);
      embedding.embeddingVersion = null;
      await expect(job.runOnce()).resolves.toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain(
        '임베딩 제공자가 없어 출력 이력 2건을 RAG에 쓸 수 없음',
      );
    });

    it('채우지 못한 이력이 남으면 실패·누락을 경고하고, 다 채우면 조용하다 (17·18)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await importCsv([line(1), line(2)]);
      embedding.embedShape.mockResolvedValue(null);
      await job.runOnce();
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
        '출력 이력 벡터 2건 생성 실패, 0건은 다음 회차로',
        `활성 버전(${VERSION}) 벡터가 있는 출력 이력 0/2건. 백필 누락이면 db:backfill-embeddings 실행`,
      ]);
      warn.mockClear();
      embedding.reset();
      await expect(job.runOnce()).resolves.toEqual({
        embedded: 2,
        failed: 0,
        left: 0,
      });
      expect(warn).not.toHaveBeenCalled();
      await expect(historyCoverage(harness.db, VERSION)).resolves.toEqual({
        total: 2,
        active: 2,
      });
    });

    it('이력이 없으면 경고하지 않는다', () => {
      expect(coverageWarning({ total: 0, active: 0 }, null)).toBeNull();
    });

    it('서버가 멈추면 진행 중인 호출을 끊고(ABORTED 기록) 끊은 이력까지 다음 회차로 미루며, 실패로 세거나 경고하지 않는다', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await importCsv([line(1), line(2), line(3)]);
      const stopping = new HistoryEmbeddingJob(
        harness.db,
        rag,
        harness.app.get(ConfigService),
      );
      // 제공자가 응답하지 않아도 30초를 기다리지 않는다
      embedding.embedShape.mockReturnValue(NEVER);
      const run = stopping.runOnce();
      await until(() => embedding.embedShape.mock.calls.length > 0);
      await stopping.onModuleDestroy();
      await expect(run).resolves.toEqual({ embedded: 0, failed: 0, left: 3 });
      expect(warn).not.toHaveBeenCalled();
      expect((await embedLogs()).map((l) => l.error)).toEqual(['ABORTED']);
    }, 5_000);
  });

  describe('백필 대상 메시 (14)', () => {
    const meshFor = async (status?: QuoteStatus, patch = {}) => {
      const f = await quoteFixture(harness);
      if (status)
        await harness.db
          .update(s.quotes)
          .set({ status })
          .where(eq(s.quotes.id, f.quote.id));
      const { analysis } = await measured(
        harness,
        f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
        {
          embedding: null,
          embeddingVersion: null,
          ...patch,
        },
      );
      return analysis.id;
    };

    it('열린 견적(DRAFT·QUOTED·IN_REVIEW) 품목의 수리 성공 메시만 채운다', async () => {
      const open = [
        await meshFor(),
        await meshFor('QUOTED'),
        await meshFor('IN_REVIEW'),
      ];
      const skipped = [
        await meshFor('EXPIRED'),
        await meshFor(undefined, { features: null }),
        await meshFor(undefined, { repairStatus: 'FAILED' }),
      ];
      const done = await meshFor(undefined, {
        embedding: [1, 0],
        embeddingVersion: VERSION,
      });
      await expect(embedOpenQuoteMeshes(harness.db, rag)).resolves.toEqual({
        embedded: 3,
        failed: 0,
        left: 0,
      });
      const ids = [...open, ...skipped, done];
      const meshes = await harness.db
        .select()
        .from(s.meshAnalyses)
        .where(inArray(s.meshAnalyses.id, ids));
      const version = new Map(meshes.map((m) => [m.id, m.embeddingVersion]));
      expect(ids.map((id) => version.get(id))).toEqual([
        VERSION,
        VERSION,
        VERSION,
        null,
        null,
        null,
        VERSION,
      ]);
      expect(sorted((await embedLogs()).map((l) => l.meshAnalysisId))).toEqual(
        sorted(open),
      );
    }, 60_000);

    it('그사이 활성 버전이 된 메시는 덮어쓰지 않는다', async () => {
      const mesh = await meshFor();
      embedding.embedShape.mockImplementationOnce(async () => {
        await harness.db
          .update(s.meshAnalyses)
          .set({ embedding: [1, 0], embeddingVersion: VERSION })
          .where(eq(s.meshAnalyses.id, mesh));
        return { vector: VECTOR, embeddingVersion: VERSION };
      });
      await expect(
        embedOpenQuoteMeshes(harness.db, rag),
      ).resolves.toMatchObject({ embedded: 0, failed: 0 });
      const [row] = await harness.db
        .select()
        .from(s.meshAnalyses)
        .where(eq(s.meshAnalyses.id, mesh));
      expect(row?.embedding).toEqual([1, 0]);
    }, 30_000);
  });

  describe('스크립트 실행 (8·9·15)', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'print-history-'));
      writeFileSync(join(dir, 'shapes_metadata.csv'), SHAPES);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const writeHistory = (...lines: string[]) =>
      writeFileSync(
        join(dir, 'print_history_dummy.csv'),
        [HEADER, ...lines].join('\n'),
      );

    it('가져오기: 넣은 수와 벡터 상태를 알리고 0으로 끝난다 (9)', async () => {
      writeHistory(line(1), line(2));
      const { code, out } = await runScript(
        'src/db/seed/import-history.ts',
        dir,
      );
      expect(out).toContain(
        '출력 이력: 추가 2, 변경 0, 그대로 0. 파일에 없는 이력 0건은 그대로 둠',
      );
      // 가져오기는 벡터를 만들지 않는다. 실제 제공자(-114)의 활성 버전 기준 누락을 알린다
      expect(out).toContain(
        `활성 버전(${SHAPE_EMBEDDING_VERSION}) 벡터가 있는 출력 이력 0/2건`,
      );
      expect(code).toBe(0);
      expect(await history()).toHaveLength(2);
    }, 60_000);

    it('가져오기: 잘못된 행이 있으면 아무것도 넣지 않고 행·칸을 알리며 1로 끝난다 (8)', async () => {
      writeHistory(line(1), line(2).replace('2026-03-02', '2026-02-30'));
      const { code, out } = await runScript(
        'src/db/seed/import-history.ts',
        dir,
      );
      expect(out).toContain('가져오지 않음 (문제 1건)');
      expect(out).toContain('3행 printed_date');
      expect(code).toBe(1);
      expect(await history()).toHaveLength(0);
    }, 60_000);

    // 활성 버전이 없을 때의 1 종료는 backfill-embeddings.spec(15)이 확인한다
    it('백필: 실제 제공자(-114)로 이력 벡터를 채우고 0으로 끝난다 (15)', async () => {
      await importCsv([line(1)]);
      // 다른 테스트가 남긴 가짜 특징값({ volume }) 메시는 실제 제공자가 키 누락으로 거절하므로 대상에서 뺀다
      await harness.db.update(s.meshAnalyses).set({ features: null });
      const { code, out } = await runScript(
        'src/quotes/backfill-embeddings.ts',
      );
      expect(out).toContain('출력 이력: 저장 1, 실패 0, 못 한 것 0');
      expect(out).toContain('열린 견적 메시: 저장 0, 실패 0, 못 한 것 0');
      expect(code).toBe(0);
      const [row] = await history();
      expect(row).toMatchObject({ embeddingVersion: SHAPE_EMBEDDING_VERSION });
      expect(row?.embedding).toHaveLength(8);
      expect((await embedLogs()).map((l) => l.error)).toEqual([null]);
    }, 60_000);
  });

  it('가져온 이력은 벡터가 생기기 전에는 RAG에 못 쓰고, 생기면 같은 재질 견적 검색이 찾는다 (C·20)', async () => {
    await importCsv([line(1)]);
    const f = await quoteFixture(harness);
    const { analysis } = await measured(
      harness,
      f.files[0]! /* NOSONAR 빼면 tsc 오류 */,
      {
        embedding: VECTOR,
        embeddingVersion: VERSION,
      },
    );
    const search = () =>
      harness.db.transaction((tx) => rag.search(tx, analysis, 'CLEAR', 5));
    await expect(search()).resolves.toMatchObject({
      available: false,
      matches: [],
    });
    await embedHistory(harness.db, rag);
    const [row] = await history();
    const result = await search();
    expect(result.available).toBe(true);
    expect(result.matches.map((m) => m.historyId)).toEqual([row?.id]);
    await expect(
      harness.db.transaction((tx) => rag.search(tx, analysis, 'STD_GREY', 5)),
    ).resolves.toMatchObject({ available: true, matches: [] });
  }, 30_000);
});
