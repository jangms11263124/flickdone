import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { and, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import {
  IntakeProvider,
  type Extraction,
  type IntakeInput,
} from '../src/ai/intake.types';
import {
  interpretResponseSchema,
  quoteResponseSchema,
} from '../src/ai/quote-intake.schema';
import {
  ANALYZER_VERSION,
  enqueueAnalysis,
} from '../src/files/analysis-request';
import { analysisResponseSchema } from '../src/files/files.schema';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  QuoteRagService,
  ShapeEmbeddingProvider,
} from '../src/quotes/quote-rag.service';
import { quoteDetailSchema } from '../src/quotes/quote.schema';
import { reviewTaskListResponseSchema } from '../src/review/review-task.schema';
import { intakeExtraction } from './support/intake.fixture';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderLogin,
} from './support/order-auth.fixture';
import {
  estimateResult,
  quoteResult,
} from './support/quote-calculation.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

/**
 * 116 통합 검증: 주문 해석 → 고객 수정 → 실제 Python 워커·통합 분석기(112) → DFM → RAG → 견적 → 검토.
 * 가짜는 두 곳뿐이다. 모델(IntakeProvider)은 호출 없이 정해진 응답을 주고,
 * 객체 저장소는 임시 폴더다(실제 MinIO 경로는 218 문서). DB·HTTP·워커·측정·임베딩·검색·판정은 실제다.
 * WORKER_TEST_PYTHON: backend/worker/requirements.txt와 AI/mesh_measurement 의존성을 설치한 Python.
 */
const python = process.env.WORKER_TEST_PYTHON;
const workerDescribe = python ? describe : describe.skip;
const workerDir = resolve(__dirname, '../worker');
const measurementDir = resolve(__dirname, '../../AI/mesh_measurement');

let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
let storage: string;
let operator: OrderLogin;
const complete = jest.fn<
  ReturnType<IntakeProvider['complete']>,
  Parameters<IntakeProvider['complete']>
>();
const calls: IntakeInput[] = [];
const output = (raw: Extraction) => ({
  rawOutput: JSON.stringify(raw),
  model: 'fake-qwen-116',
  latencyMs: 3,
});

// ---------- 실제 메시(STL) ----------
type Vec = [number, number, number];
function binaryStl(triangles: [Vec, Vec, Vec][]): Buffer {
  const buffer = Buffer.alloc(84 + 50 * triangles.length);
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach(([a, b, c], index) => {
    const u: Vec = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    let offset = 84 + index * 50;
    for (const value of [...n.map((x) => x / length), ...a, ...b, ...c]) {
      buffer.writeFloatLE(value, offset);
      offset += 4;
    }
  });
  return buffer;
}
/** 바깥을 향한 닫힌 직육면체 12면 */
function box(x: number, y: number, z: number): Buffer {
  const p = (i: number): Vec => [i & 1 ? x : 0, i & 2 ? y : 0, i & 4 ? z : 0];
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return binaryStl(
    quads.flatMap(([a, b, c, d]) => [
      [p(a!), p(b!), p(c!)],
      [p(a!), p(c!), p(d!)],
    ]),
  );
}
/** 닫힌 UV 구. rings=sectors=324이면 209,304면·10,465,284바이트(10MiB 이하, 218 검증 파일과 같은 면 수) */
function sphere(radius: number, rings: number, sectors: number): Buffer {
  const point = (ring: number, sector: number): Vec => {
    const theta = (Math.PI * ring) / rings;
    const phi = (2 * Math.PI * sector) / sectors;
    return [
      radius * Math.sin(theta) * Math.cos(phi) + radius,
      radius * Math.sin(theta) * Math.sin(phi) + radius,
      radius * Math.cos(theta) + radius,
    ];
  };
  const triangles: [Vec, Vec, Vec][] = [];
  for (let ring = 0; ring < rings; ring++)
    for (let sector = 0; sector < sectors; sector++) {
      const a = point(ring, sector);
      const b = point(ring + 1, sector);
      const c = point(ring + 1, sector + 1);
      const d = point(ring, sector + 1);
      if (ring > 0) triangles.push([a, b, d]);
      if (ring < rings - 1) triangles.push([b, c, d]);
    }
  return binaryStl(triangles);
}

// ---------- 업로드 완료 상태의 파일과 실제 분석 요청 ----------
async function uploaded(
  owner: OrderLogin,
  bytes: Buffer,
  name: string,
  uploadKey?: string,
) {
  const id = randomUUID();
  const storageKey = `files/${id}`;
  const target = join(storage, storageKey);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  const [file] = await context.db
    .insert(s.uploadedFiles)
    .values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: owner.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: name,
      uploadKey: uploadKey ?? `uploads/${id}`,
      storageKey,
      sizeBytes: bytes.length,
    })
    .returning();
  if (!file) throw new Error('시험 파일 생성 실패');
  // files.service의 complete와 같은 함수로 실제 분석 요청(작업·outbox)을 만든다
  const job = await context.db.transaction((tx) =>
    enqueueAnalysis(
      tx,
      { id, storageKey, unit: 'MM', uploadKey: file.uploadKey },
      'UPLOAD',
    ),
  );
  return { ...file, job };
}

/** 운영 설정(WORKER_ANALYZER=analysis_worker.mesh_analyzer:analyze)과 같은 실제 분석기로 대기 작업을 처리한다 */
function runWorker(jobs: number): Promise<string[]> {
  const program = `
import hashlib, json, os, shutil
from pathlib import Path
from analysis_worker.local import LocalSubscription
from analysis_worker.mesh_analyzer import ANALYZER_VERSION
from analysis_worker.models import WorkerError
from analysis_worker.repository import JobRepository
from analysis_worker.service import AnalysisWorker
root = Path(os.environ['WORKER_TEST_STORAGE'])
class DirectoryStorage:
    def download(self, key, path, size, checkpoint):
        checkpoint()
        source = root / key
        if not source.is_file():
            raise WorkerError('STORAGE_UNAVAILABLE')
        data = source.read_bytes()
        if len(data) != size:
            raise WorkerError('SOURCE_SIZE_MISMATCH')
        path.write_bytes(data)
        return hashlib.sha256(data).hexdigest()
    def upload(self, key, path, checkpoint):
        checkpoint()
        target = root / key
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
    def exists(self, key):
        if not (root / key).is_file():
            raise WorkerError('STORAGE_UNAVAILABLE')
repo = JobRepository(os.environ['DATABASE_URL'])
queue = LocalSubscription(repo, ANALYZER_VERSION)
worker = AnalysisWorker(repo, queue, DirectoryStorage(),
    'analysis_worker.mesh_analyzer:analyze', ANALYZER_VERSION)
results = []
for _ in range(int(os.environ['WORKER_TEST_JOBS'])):
    messages = queue.pull()
    if not messages:
        break
    results.append(worker.handle(messages[0]))
print(json.dumps(results))
`;
  return new Promise((accept, reject) => {
    let stdout = '';
    const child = spawn(python! /* NOSONAR 빼면 tsc 오류 */, ['-c', program], {
      cwd: workerDir,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PYTHONPATH: [workerDir, measurementDir].join(
          process.platform === 'win32' ? ';' : ':',
        ),
        WORKER_TEST_STORAGE: storage,
        WORKER_TEST_JOBS: String(jobs),
      },
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
      timeout: 170000,
      windowsHide: true,
    });
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.on('error', () => reject(new Error('로컬 워커 실행 실패')));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error('로컬 워커 프로세스 실패'));
      try {
        accept(JSON.parse(stdout.trim().split('\n').pop()!) as string[]);
      } catch {
        reject(new Error('로컬 워커 결과 없음'));
      }
    });
  });
}

// ---------- HTTP ----------
const http = () => request(context.app.getHttpServer());
async function createQuote(
  owner: OrderLogin,
  files: { publicId: string }[],
  requestText: string,
) {
  const response = await http()
    .post('/api/v1/quotes')
    .set('Authorization', owner.authorization)
    .send({ requestText, items: files.map((f) => ({ fileId: f.publicId })) })
    .expect(201);
  const quote = quoteResponseSchema.parse(response.body);
  const [row] = await context.db
    .select()
    .from(s.quotes)
    .where(eq(s.quotes.quoteNo, quote.quoteNo));
  if (!row) throw new Error('시험 견적 생성 실패');
  return { customer: owner, quoteNo: quote.quoteNo, quote: row };
}
type Quote = Awaited<ReturnType<typeof createQuote>>;
const interpret = (q: Quote, text: string) =>
  http()
    .post(`/api/v1/quotes/${q.quoteNo}/interpret`)
    .set('Authorization', q.customer.authorization)
    .send({ text });
const patchItem = (q: Quote, itemNo: number, body: object) =>
  http()
    .patch(`/api/v1/quotes/${q.quoteNo}/items/${itemNo}`)
    .set('Authorization', q.customer.authorization)
    .send(body);
/** quote-calculation.fixture의 quoteRequest와 같은 요청. 이 파일의 견적에는 파일 목록이 없어 따로 둔다 */
function quoteRequest(
  q: Quote,
  action: 'estimate' | 'finalize',
  key?: string,
  body: { acceptReview?: boolean } = {},
) {
  const pending = http()
    .post(`/api/v1/quotes/${q.quoteNo}/${action}`)
    .set('Authorization', q.customer.authorization)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
  return key ? pending.set('Idempotency-Key', key) : pending;
}
async function detail(q: Quote) {
  const response = await http()
    .get(`/api/v1/quotes/${q.quoteNo}`)
    .set('Authorization', q.customer.authorization)
    .expect(200);
  return quoteResponseSchema.parse(response.body);
}
/** 확정 뒤 재조회. 초안 전용 quoteResponseSchema가 아니라 상세 응답 전체(초안·확정) 스키마로 읽는다 */
async function finalizedDetail(q: Quote) {
  const response = await http()
    .get(`/api/v1/quotes/${q.quoteNo}`)
    .set('Authorization', q.customer.authorization)
    .expect(200);
  return quoteDetailSchema.parse(response.body);
}
async function analysisOf(owner: OrderLogin, fileId: string) {
  const response = await http()
    .get(`/api/v1/files/${fileId}/analysis`)
    .set('Authorization', owner.authorization)
    .expect(200);
  return analysisResponseSchema.parse(response.body);
}
async function openTask(quoteNo: string) {
  const response = await http()
    .get('/api/v1/admin/review-tasks')
    .set('Authorization', operator.authorization)
    .expect(200);
  return reviewTaskListResponseSchema
    .parse(response.body)
    .items.find((task) => task.quoteNo === quoteNo);
}
async function meshOf(fileId: string) {
  const [file] = await context.db
    .select()
    .from(s.uploadedFiles)
    .where(eq(s.uploadedFiles.publicId, fileId));
  const [job] = await context.db
    .select()
    .from(s.analysisJobs)
    .where(eq(s.analysisJobs.id, file!.currentAnalysisJobId!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
  const [mesh] = await context.db
    .select()
    .from(s.meshAnalyses)
    .where(eq(s.meshAnalyses.id, job!.meshAnalysisId!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
  return { job: job!, mesh: mesh! };
}

/** 모델 출력: 품목마다 파일 참조를 맞추고 patch로 품목별 값을 바꾼다 */
function extraction(
  input: IntakeInput,
  patch: (itemNo: number) => Partial<Extraction['items'][number]>,
): Extraction {
  const raw = intakeExtraction();
  raw.items = input.items.map(
    (item) =>
      intakeExtraction({
        line_ref: `ITEM-${item.itemNo}`,
        file_ref: item.fileRef,
        ...patch(item.itemNo),
      }).items[0]!,
  );
  return raw;
}
const noQuantity = {
  quantity: null,
  raw_fields: {
    material: '투명 레진',
    quantity: null,
    finishes: null,
    due: null,
  },
};

workerDescribe(
  '116 주문 해석·DFM·RAG 통합 (실제 워커·분석기, 모델 호출 없음)',
  () => {
    jest.setTimeout(180000);
    beforeAll(async () => {
      storage = mkdtempSync(join(tmpdir(), 'ai116-storage-'));
      context = await createOrderAuthHarness((builder) =>
        builder.overrideProvider(IntakeProvider).useValue({ complete }),
      );
      await context.db.transaction((tx) =>
        writePolicySnapshot(tx, samplePricingPolicy, {}),
      );
      operator = await registerAndLogin(context, 'OPERATOR');
    }, 120000);
    afterAll(async () => {
      await context?.close();
      if (storage) rmSync(storage, { recursive: true, force: true });
    });
    beforeEach(() => {
      calls.length = 0;
      complete.mockReset();
    });

    it('다중 품목: 해석 → 되물음·후속 답변 → 고객 확정·직접 수정 → 실제 분석 → DFM·자동 견적까지 저장·재조회된다', async () => {
      const customer = await registerAndLogin(context);
      const a = await uploaded(customer, box(40, 20, 30), 'bracket.stl');
      const b = await uploaded(customer, box(12, 12, 6), 'cap.stl');
      const q = await createQuote(
        customer,
        [a, b],
        '투명 레진으로 첫 번째는 2개, 두 번째는 나중에 알려 드릴게요',
      );

      // 1회차: 두 번째 품목 수량이 없어 되묻는다
      complete.mockImplementationOnce((input) => {
        calls.push(structuredClone(input));
        return Promise.resolve(
          output(
            extraction(input, (itemNo) => (itemNo === 2 ? noQuantity : {})),
          ),
        );
      });
      const first = interpretResponseSchema.parse(
        (await interpret(q, '투명 레진으로 첫 번째는 2개요').expect(200)).body,
      );
      expect(first.missing).toEqual([{ itemNo: 2, field: 'quantity' }]);
      expect(first.questions.some((x) => x.includes('수량'))).toBe(true);
      expect(calls[0]?.items.map((item) => item.fileRef)).toEqual([
        a.publicId,
        b.publicId,
      ]);
      // 제안은 고객 확정 전까지 저장하지 않는다
      expect(
        (await detail(q)).items.map((item) => item.options.materialCode),
      ).toEqual([null, null]);

      // 2회차: 후속 답변이 질문과 함께 모델 입력으로 들어간다
      complete.mockImplementationOnce((input) => {
        calls.push(structuredClone(input));
        return Promise.resolve(
          output(
            extraction(input, (itemNo) =>
              itemNo === 2 ? { quantity: 5 } : {},
            ),
          ),
        );
      });
      const second = interpretResponseSchema.parse(
        (await interpret(q, '두 번째는 5개요').expect(200)).body,
      );
      expect(calls[1]?.history.find((h) => h.round === 1)).toMatchObject({
        round: 1,
        answer: '두 번째는 5개요',
      });
      expect(second.missing).toEqual([]);
      expect(second.items.map((item) => item.fields)).toEqual([
        { materialCode: 'CLEAR', quantity: 2 },
        { materialCode: 'CLEAR', quantity: 5 },
      ]);

      // 고객 확정 → 고객 직접 수정(수량·후가공)
      for (const item of second.items)
        await patchItem(q, item.itemNo, item.fields).expect(200);
      await patchItem(q, 1, { quantity: 3, finishCodes: ['SANDING'] }).expect(
        200,
      );
      const saved = await detail(q);
      expect(saved).toMatchObject({
        status: 'DRAFT',
        needsReview: false,
        interpretation: { round: 2, manualInputRequired: false },
      });
      expect(saved.items.map((item) => item.options)).toEqual([
        expect.objectContaining({
          materialCode: 'CLEAR',
          quantity: 3,
          finishCodes: ['SANDING'],
        }),
        expect.objectContaining({
          materialCode: 'CLEAR',
          quantity: 5,
          finishCodes: [],
        }),
      ]);

      // 분석 전: 확정은 막고 미리보기는 부분 결과
      await quoteRequest(q, 'finalize', randomUUID()).expect(409);
      expect(
        estimateResult((await quoteRequest(q, 'estimate').expect(200)).body)
          .summary.partial,
      ).toBe(true);

      // 실제 워커·통합 분석기
      expect(await runWorker(2)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
      expect(await analysisOf(customer, a.publicId)).toMatchObject({
        status: 'SUCCEEDED',
        attempts: 1,
        computable: true,
        bboxMm: { x: 40, y: 20, z: 30 },
        volumeMm3: 24000,
      });
      expect(await analysisOf(customer, b.publicId)).toMatchObject({
        status: 'SUCCEEDED',
        bboxMm: { x: 12, y: 12, z: 6 },
      });
      const { mesh } = await meshOf(a.publicId);
      expect(mesh.analyzerVersion).toBe(ANALYZER_VERSION);
      expect(mesh.features).toMatchObject({ bboxXMm: 40, volumeMm3: 24000 });

      const estimate = estimateResult(
        (await quoteRequest(q, 'estimate').expect(200)).body,
      );
      expect(estimate.items.map((item) => item.analysis.status)).toEqual([
        'SUCCEEDED',
        'SUCCEEDED',
      ]);
      for (const item of estimate.items) {
        expect(
          item.dfm.checks
            .map((check) => check.ruleCode)
            .sort((x, y) => x.localeCompare(y)),
        ).toEqual([
          'BUILD_VOLUME',
          'ENCLOSED_CAVITY',
          'MESH_ERROR',
          'MIN_FEATURE',
          'MIN_WALL',
          'OVERHANG',
        ]);
      }
      // 미세 피처는 국소 벽(모든 면 광선) 최솟값이 전체 최솟값 MEASURED다. 상자라 가장 짧은 변이다 (S15P31D110-441)
      expect(
        estimate.items.map((item) =>
          item.dfm.checks.find((check) => check.ruleCode === 'MIN_FEATURE'),
        ),
      ).toMatchObject([
        { verdict: 'PASS', measured: 20 },
        { verdict: 'PASS', measured: 6 },
      ]);
      expect(Number(mesh.minFeatureMm)).toBe(20);
      expect(estimate.items.map((item) => item.calcStatus)).toEqual([
        'COMPUTED',
        'COMPUTED',
      ]);
      expect(estimate).toMatchObject({
        reviewRequired: false,
        reviewItemNos: [],
      });

      // 분석 후처리가 실제 메시 특징값으로 활성 버전 임베딩을 저장했다
      const embedded = (await meshOf(a.publicId)).mesh;
      expect(embedded.embeddingVersion).toBe(
        context.app.get(ShapeEmbeddingProvider).embeddingVersion,
      );

      const finalized = quoteResult(
        (await quoteRequest(q, 'finalize', randomUUID()).expect(201)).body,
      );
      expect(finalized).toMatchObject({ status: 'QUOTED' });
      expect(await openTask(q.quoteNo)).toBeUndefined();
      const refreshed = await finalizedDetail(q);
      expect(refreshed.status).toBe('QUOTED');
      expect(refreshed.items.map((item) => item.options.quantity)).toEqual([
        3, 5,
      ]);
    });

    it('실제 메시 특징값의 임베딩으로 같은 재질 출력 이력을 찾는다 (115 남은 확인)', async () => {
      const customer = await registerAndLogin(context);
      // 다른 시험과 원본 해시가 겹치면 워커가 REUSED로 재사용하므로 고유 치수를 쓴다
      const file = await uploaded(
        customer,
        box(36, 18, 27),
        'history-target.stl',
      );
      expect(await runWorker(1)).toEqual(['SUCCEEDED']);
      const q = await createQuote(customer, [file], '투명 레진 2개');
      await patchItem(q, 1, { materialCode: 'CLEAR', quantity: 2 }).expect(200);
      await quoteRequest(q, 'estimate').expect(200); // 임베딩 준비
      const { mesh } = await meshOf(file.publicId);
      const provider = context.app.get(ShapeEmbeddingProvider);
      const embed = async (features: Record<string, number>) =>
        (await provider.embedShape(features, new AbortController().signal))!;
      const features = mesh.features as Record<string, number>;
      const scaled = (k: number) =>
        Object.fromEntries(
          Object.entries(features).map(([key, value]) => [
            key,
            key === 'overhangRatio' ? value : value * k,
          ]),
        );
      const rows = [
        { no: 'PH-116-1', material: 'CLEAR', features },
        { no: 'PH-116-2', material: 'CLEAR', features: scaled(2.5) },
        { no: 'PH-116-3', material: 'STD_GREY', features },
      ];
      for (const row of rows) {
        const { vector, embeddingVersion } = await embed(row.features);
        await context.db.insert(s.printHistory).values({
          id: randomUUID(),
          historyNo: row.no,
          printedDate: new Date('2026-10-01'),
          materialCode: row.material,
          layerHeightMm: '0.05',
          quantity: 1,
          predictedPrintSeconds: 3600,
          actualPrintSeconds: 3960,
          predictedMaterialMm3: '24000',
          actualMaterialMm3: '25200',
          features: row.features,
          embedding: vector,
          embeddingVersion,
        });
      }
      try {
        const rag = context.app.get(QuoteRagService);
        const result = await context.db.transaction((tx) =>
          rag.search(tx, mesh, 'CLEAR', 5),
        );
        expect(result.available).toBe(true);
        expect(result.embeddingVersion).toBe(provider.embeddingVersion);
        // 다른 재질은 섞이지 않고, 같은 형상이 먼저 온다
        expect(result.matches).toHaveLength(2);
        const [same, larger] = result.matches.map((m) => Number(m.similarity));
        expect(same).toBeGreaterThan(0.999);
        expect(same).toBeGreaterThan(larger!); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
      } finally {
        await context.db.delete(s.printHistory).where(
          inArray(
            s.printHistory.historyNo,
            rows.map((r) => r.no),
          ),
        );
      }
    });

    it('AI 실패 2회는 수동 입력·검토 표시로 이어지고, 고객 입력과 실제 분석 뒤 AI_UNRESOLVED 검토가 된다', async () => {
      const customer = await registerAndLogin(context);
      const file = await uploaded(customer, box(30, 30, 10), 'plate.stl');
      const q = await createQuote(customer, [file], '투명 레진 4개');
      complete.mockRejectedValue(new Error('private transport detail'));
      expect(
        interpretResponseSchema.parse(
          (await interpret(q, '투명 레진 4개').expect(200)).body,
        ),
      ).toMatchObject({ manualInputRequired: true, needsReview: false });
      expect(
        interpretResponseSchema.parse(
          (await interpret(q, '투명 레진 4개').expect(200)).body,
        ),
      ).toMatchObject({ manualInputRequired: true, needsReview: true });
      await patchItem(q, 1, { materialCode: 'CLEAR', quantity: 4 }).expect(200);
      expect(await detail(q)).toMatchObject({
        status: 'DRAFT',
        needsReview: true,
      });
      expect(await runWorker(1)).toEqual(['SUCCEEDED']);
      const estimate = estimateResult(
        (await quoteRequest(q, 'estimate').expect(200)).body,
      );
      expect(estimate.reviewRequired).toBe(true);
      // 검토로 가는 견적 받기는 고객 확인(acceptReview)이 있어야 한다 (S15P31D110-286)
      await quoteRequest(q, 'finalize', randomUUID(), {
        acceptReview: true,
      }).expect(201);
      const task = await openTask(q.quoteNo);
      // 분석은 성공했고 DFM 검토 사유가 없어 검토 사유는 AI 미해결만 남는다 (S15P31D110-243·441)
      expect(task?.reasonCodes).toEqual(['AI_UNRESOLVED']);
    });

    it('손상 메시는 실제 파싱 실패로 저장되고 재업로드 안내(422)로 견적이 막힌다', async () => {
      const customer = await registerAndLogin(context);
      const file = await uploaded(
        customer,
        Buffer.from('solid broken\nfacet normal 0 0 1\nendsolid broken\n'),
        'broken.stl',
      );
      const q = await createQuote(customer, [file], '투명 레진 1개');
      await patchItem(q, 1, { materialCode: 'CLEAR', quantity: 1 }).expect(200);
      const [status] = await runWorker(1);
      expect(status).not.toBe('SUCCEEDED');
      expect(await analysisOf(customer, file.publicId)).toMatchObject({
        status: 'FAILED',
        computable: false,
        bboxMm: null,
      });
      const [saved] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, file.id));
      expect(saved?.status).toBe('INVALID');
      // 미리보기·확정 모두 0/PASS로 채우지 않고 파일을 다시 올리게 한다
      const preview = await quoteRequest(q, 'estimate').expect(422);
      expect(preview.body).toMatchObject({
        error: { code: 'FILE_INVALID', details: { itemNo: 1 } },
      });
      await quoteRequest(q, 'finalize', randomUUID()).expect(422);
    });

    it('10MiB 이하 STL: 분석 요청→분석→견적 미리보기·확정 시간을 기록한다', async () => {
      const customer = await registerAndLogin(context);
      const bytes = sphere(20, 324, 324);
      expect(bytes.length).toBeLessThanOrEqual(10 * 1024 * 1024);
      const started = performance.now();
      const file = await uploaded(customer, bytes, 'sphere-10mib.stl');
      const q = await createQuote(customer, [file], '투명 레진 1개');
      await patchItem(q, 1, { materialCode: 'CLEAR', quantity: 1 }).expect(200);
      const queued = performance.now();
      expect(await runWorker(1)).toEqual(['SUCCEEDED']);
      const analyzed = performance.now();
      const estimate = estimateResult(
        (await quoteRequest(q, 'estimate').expect(200)).body,
      );
      const estimated = performance.now();
      await quoteRequest(q, 'finalize', randomUUID()).expect(201);
      const finalizedAt = performance.now();
      const { job, mesh } = await meshOf(file.publicId);
      const [row] = await context.db
        .select()
        .from(s.analysisJobs)
        .where(and(eq(s.analysisJobs.id, job.id)));
      const timing = {
        bytes: bytes.length,
        triangles: (bytes.length - 84) / 50,
        setupMs: Math.round(queued - started),
        workerProcessMs: Math.round(analyzed - queued),
        attemptMs:
          row?.attemptStartedAt && row.finishedAt
            ? row.finishedAt.getTime() - row.attemptStartedAt.getTime()
            : null,
        estimateMs: Math.round(estimated - analyzed),
        finalizeMs: Math.round(finalizedAt - estimated),
        totalMs: Math.round(finalizedAt - started),
        calcStatus: estimate.items[0]?.calcStatus,
        reviewRequired: estimate.reviewRequired,
        bboxMm: [mesh.bboxXMm, mesh.bboxYMm, mesh.bboxZMm],
      };
      process.stdout.write(`AI116_TIMING ${JSON.stringify(timing)}\n`);
      expect(estimate.items[0]?.analysis.status).toBe('SUCCEEDED');
    });

    it('고객이 올리지 않은 파일(말로 만든 결과)은 실제 분석기가 크기와 상관없이 2만 면 이하 화면용 미리보기를 만든다 (S15P31D110-452)', async () => {
      const customer = await registerAndLogin(context);
      const bytes = sphere(20, 160, 160); // 50,880면 · 약 2.5MB (10MiB 이하)
      const generated = await uploaded(
        customer,
        bytes,
        'cat.stl',
        `model-jobs/mjb_test/${randomUUID()}/result.stl`,
      );
      const upload = await uploaded(customer, bytes, 'mine.stl');
      expect(await runWorker(2)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
      const shown = await meshOf(generated.publicId);
      expect(shown.mesh.previewStorageKey).toMatch(/^analyses\//);
      const preview = readFileSync(
        join(storage, shown.mesh.previewStorageKey!), // NOSONAR 단언을 빼면 tsc 오류(TS2345, null 불가)
      );
      const faces = preview.readUInt32LE(80);
      expect(faces).toBeGreaterThan(0);
      expect(faces).toBeLessThanOrEqual(20_000);
      // 측정은 원본 메시 그대로, 고객이 올린 파일은 지금처럼 미리보기를 만들지 않는다
      expect(shown.mesh.triangleCount).toBe((bytes.length - 84) / 50);
      expect((await meshOf(upload.publicId)).mesh.previewStorageKey).toBeNull();
    });
  },
);
