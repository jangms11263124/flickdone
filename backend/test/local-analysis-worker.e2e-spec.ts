import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  ANALYZER_VERSION,
  enqueueAnalysis,
} from '../src/files/analysis-request';
import { analysisResponseSchema } from '../src/files/files.schema';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { createOrderAuthHarness } from './support/order-auth.fixture';
import {
  estimateResult,
  quoteFixture,
  quoteRequest,
} from './support/quote-calculation.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

// Explicit opt-in: a Python environment with backend/worker/requirements.txt installed.
// Measurement and object storage are synthetic; DB, child execution and HTTP are real.
const python = process.env.WORKER_TEST_PYTHON;
const workerDescribe = python ? describe : describe.skip;
let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;

function runWorker(basic: boolean): Promise<void> {
  const program = `
import os
from analysis_worker.local import LocalSubscription
from analysis_worker.repository import JobRepository
from analysis_worker.service import AnalysisWorker
from tests.fixtures import ANALYZER_VERSION, FakeStorage
repo = JobRepository(os.environ['DATABASE_URL'])
queue = LocalSubscription(repo, ANALYZER_VERSION)
worker = AnalysisWorker(repo, queue, FakeStorage(),
    'tests.fixtures:${basic ? 'basic_only' : 'analyze'}', ANALYZER_VERSION)
messages = queue.pull()
assert len(messages) == 1
assert worker.handle(messages[0]) == '${basic ? 'FAILED' : 'SUCCEEDED'}'
`;
  return new Promise((accept, reject) => {
    const child = spawn(python! /* NOSONAR 빼면 tsc 오류 */, ['-c', program], {
      cwd: resolve(__dirname, '../worker'),
      env: { ...process.env, NODE_ENV: 'development' },
      stdio: 'ignore',
      shell: false,
      timeout: 20000,
      windowsHide: true,
    });
    child.on('error', () => reject(new Error('로컬 워커 시험 실행 실패')));
    child.on('close', (code) =>
      code === 0 ? accept() : reject(new Error('로컬 워커 시험 프로세스 실패')),
    );
  });
}

async function fixture(basic = false) {
  const f = await quoteFixture(context);
  const file = f.files[0]!;
  await context.db
    .update(s.uploadedFiles)
    .set({ sizeBytes: 5 })
    .where(eq(s.uploadedFiles.id, file.id));
  const job = await context.db.transaction((tx) =>
    enqueueAnalysis(
      tx,
      {
        id: file.id,
        storageKey: file.storageKey!,
        unit: 'MM',
        uploadKey: file.uploadKey,
      },
      'UPLOAD',
    ),
  );
  // Match the explicitly synthetic analyzer's version in this disposable database.
  await context.db
    .update(s.analysisJobs)
    .set({ analyzerVersion: 'worker-test-1' })
    .where(eq(s.analysisJobs.id, job.id));
  const [event] = await context.db
    .select()
    .from(s.outboxEvents)
    .where(eq(s.outboxEvents.aggregateId, job.id));
  if (!event) throw new Error('시험 분석 요청 없음');
  const settings = { repair: !basic, wallPercentile: 1, overhangAngleDeg: 45 };
  await context.db
    .update(s.outboxEvents)
    .set({
      payload: {
        ...event.payload,
        analyzerVersion: 'worker-test-1',
        settings,
        settingsHash: createHash('sha256')
          .update(JSON.stringify(settings))
          .digest('hex'),
      },
    })
    .where(eq(s.outboxEvents.aggregateId, job.id));
  return { ...f, file, job };
}

workerDescribe('163 로컬 Python 저장 → NestJS 분석 조회·DFM 견적', () => {
  jest.setTimeout(30000);
  beforeAll(async () => {
    context = await createOrderAuthHarness();
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  });
  afterAll(async () => context?.close());

  it('Python 결과를 기존 분석 API로 읽고 실제 DFM·견적 계산에 사용한다', async () => {
    const f = await fixture();
    await runWorker(false);
    // 운영처럼 워커와 BE 버전이 같은 상태로 맞춘다. 견적은 BE 현재 버전의 결과만 쓴다 (-208)
    for (const table of [s.analysisJobs, s.meshAnalyses])
      await context.db
        .update(table)
        .set({ analyzerVersion: ANALYZER_VERSION })
        .where(eq(table.analyzerVersion, 'worker-test-1'));
    const response = await request(context.app.getHttpServer())
      .get(`/api/v1/files/${f.file.publicId}/analysis`)
      .set('Authorization', f.customer.authorization)
      .expect(200);
    expect(analysisResponseSchema.parse(response.body)).toMatchObject({
      status: 'SUCCEEDED',
      attempts: 1,
      computable: true,
      bboxMm: { x: 40, y: 20, z: 30 },
      volumeMm3: 1000,
    });
    const result = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(result.items[0]).toMatchObject({
      analysis: { status: 'SUCCEEDED' },
      calcStatus: 'COMPUTED',
      pricingSource: 'ENGINE',
      dfm: { verdict: 'PASS' },
    });
    expect(result.items[0]?.price?.lineTotal).toBeGreaterThan(0);
    expect(result.items[0]?.dfm.checks).not.toHaveLength(0);
    const [job] = await context.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.id, f.job.id));
    expect(job?.meshAnalysisId).not.toBeNull();
    const [event] = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, f.job.id));
    expect(event?.status).toBe('PENDING');
  });

  it('기본 측정은 성공 저장하지 않고, 분석은 1번만 시도하므로 바로 실패로 끝낸다', async () => {
    const f = await fixture(true);
    await runWorker(true);
    const response = await request(context.app.getHttpServer())
      .get(`/api/v1/files/${f.file.publicId}/analysis`)
      .set('Authorization', f.customer.authorization)
      .expect(200);
    expect(analysisResponseSchema.parse(response.body)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      failureReason: 'WORKER_ERROR',
      computable: false,
      bboxMm: null,
      notice: { code: 'ANALYSIS_FAILED' },
    });
    const [job] = await context.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.id, f.job.id));
    expect(job?.meshAnalysisId).toBeNull();
    const preview = estimateResult(
      (await quoteRequest(context, f, 'estimate').expect(200)).body,
    );
    expect(preview.items[0]).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      price: null,
      analysis: { status: 'FAILED' },
    });
    expect(preview.summary.partial).toBe(true);
    // 실패한 분석은 다시 분석하거나 그대로 검토를 요청할 수 있다(분석 안내 ANALYSIS_FAILED)
    await quoteRequest(context, f, 'finalize').expect(201);
  });
});
