import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { promisify } from 'node:util';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { ANALYZER_VERSION } from '../src/files/analysis-request';
import {
  analysisResponseSchema,
  uploadUrlResponseSchema,
} from '../src/files/files.schema';
import {
  reviewResolutionResponseSchema,
  reviewTaskDetailResponseSchema,
  type AdjustInput,
} from '../src/review/review-task.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { fakeWorkerS3 } from './support/fake-worker-s3';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { quoteResult } from './support/quote-calculation.fixture';

const python = process.env.MESH_WORKER_TEST_PYTHON;
const describeWorker =
  python && process.env.DATABASE_URL ? describe : describe.skip;

/** 생성된 binary STL의 정점에서 각 축의 길이를 읽는다. */
function stlExtents(bytes: Buffer) {
  const triangles = bytes.readUInt32LE(80);
  expect(triangles).toBeGreaterThan(0);
  expect(bytes.length).toBe(84 + triangles * 50);
  return [0, 1, 2].map((axis) => {
    const coordinates = Array.from({ length: triangles * 3 }, (_, index) =>
      bytes.readFloatLE(
        84 + Math.floor(index / 3) * 50 + 12 + (index % 3) * 12 + axis * 4,
      ),
    );
    return Math.max(...coordinates) - Math.min(...coordinates);
  });
}

describeWorker('95 실제 INCH 모델 재분석과 운영자 견적 조정', () => {
  jest.setTimeout(120_000);
  let context: OrderAuthHarness;
  let s3: Awaited<ReturnType<typeof fakeWorkerS3>>;
  const storage = new FakeObjectStorage();
  const http = () => request(context.app.getHttpServer());

  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    s3 = await fakeWorkerS3(storage);
  });

  afterAll(async () => {
    await s3?.close();
    await context?.close();
  });

  it('25.4mm 출력 STL을 생성하고 변환 누락으로 막혔던 조정을 완료한다', async () => {
    const customer = await registerAndLogin(context);
    const operator = await registerAndLogin(context, 'OPERATOR');
    const source = readFileSync(
      resolve(__dirname, '../../docs/ai/samples/265-v2/source-inch.stl'),
    );
    expect(stlExtents(source)).toEqual([1, 1, 1]);
    const upload = await http()
      .post('/api/v1/files/upload-url')
      .set('Authorization', customer.authorization)
      .send({
        fileName: 'cube.stl',
        sizeBytes: source.length,
        kind: 'MODEL',
        unit: 'INCH',
      })
      .expect(201);
    const { fileId, contentType } = uploadUrlResponseSchema.parse(upload.body);
    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    storage.put(file!.uploadKey, source.length, contentType, source);
    await http()
      .post(`/api/v1/files/${fileId}/complete`)
      .set('Authorization', customer.authorization)
      .expect(200);
    // 실패한 첫 분석만 준비한다. 재분석 결과와 출력 파일은 실제 워커가 만든다.
    await context.db
      .update(s.analysisJobs)
      .set({
        status: 'FAILED',
        failureReason: 'WORKER_ERROR',
        finishedAt: new Date(),
      })
      .where(eq(s.analysisJobs.fileId, file!.id));

    const options = { materialCode: 'STD_GREY', quantity: 50, finishCodes: [] };
    const created = await http()
      .post('/api/v1/quotes')
      .set('Authorization', customer.authorization)
      .send({ requestText: '1인치 큐브 50개', items: [{ fileId, ...options }] })
      .expect(201);
    const { quoteNo } = created.body as { quoteNo: string };
    const finalized = await http()
      .post(`/api/v1/quotes/${quoteNo}/finalize`)
      .set('Authorization', customer.authorization)
      .send({ acceptReview: true })
      .expect(201);
    expect(quoteResult(finalized.body).status).toBe('IN_REVIEW');
    const [task] = await context.db
      .select({ id: s.reviewTasks.publicId, quoteId: s.quotes.id })
      .from(s.reviewTasks)
      .innerJoin(s.quotes, eq(s.quotes.id, s.reviewTasks.quoteId))
      .where(eq(s.quotes.quoteNo, quoteNo));
    const taskPath = `/api/v1/admin/review-tasks/${task!.id}`;
    const detail = async () =>
      reviewTaskDetailResponseSchema.parse(
        (
          await http()
            .get(taskPath)
            .set('Authorization', operator.authorization)
            .expect(200)
        ).body,
      );
    const adjust = (items: AdjustInput['items']) =>
      http()
        .post(`${taskPath}/adjust`)
        .set('Authorization', operator.authorization)
        .send({ items, reason: '출력 파일 확인' });
    const before = await adjust([
      {
        itemNo: 1,
        options,
        unitPrice: 3000,
        leadTimeBusinessDays: 7,
        orientation: 'ORIGINAL',
      },
    ]).expect(409);
    expect((before.body as ErrorBody).error.code).toBe(
      'UNIT_CONVERSION_REQUIRED',
    );
    expect((await detail()).items[0]?.adjustmentMode).toBe('MANUAL');

    const queued = await http()
      .post(`/api/v1/admin/files/${fileId}/reanalyze`)
      .set('Authorization', operator.authorization)
      .expect(202);
    expect(analysisResponseSchema.parse(queued.body).status).toBe('QUEUED');
    expect((await detail()).items[0]).toMatchObject({
      adjustmentMode: 'ANALYZING',
      analysisUpdateAvailable: false,
    });

    const { stderr } = await promisify(execFile)(
      python!, // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
      ['-m', 'analysis_worker', '--mode', 'local', '--once'],
      {
        cwd: resolve(__dirname, '../worker'),
        env: {
          ...process.env,
          NODE_ENV: 'development',
          PYTHONPATH: [
            resolve(__dirname, '../worker'),
            resolve(__dirname, '../../AI/mesh_measurement'),
          ].join(delimiter),
          STORAGE_ENDPOINT: s3.endpoint,
          STORAGE_BUCKET: 'test',
          STORAGE_ACCESS_KEY: 'test',
          STORAGE_SECRET_KEY: 'test',
          WORKER_ANALYZER: 'analysis_worker.mesh_analyzer:analyze',
          WORKER_ANALYZER_VERSION: ANALYZER_VERSION,
        },
        timeout: 90_000,
        windowsHide: true,
      },
    );
    expect(stderr).toMatch(/JOB_COMPLETED worker=analysis .*outcome=SUCCEEDED/);
    const result = await http()
      .get(`/api/v1/files/${fileId}/analysis`)
      .set('Authorization', operator.authorization)
      .expect(200);
    const analysis = analysisResponseSchema.parse(result.body);
    expect(analysis.status).toBe('SUCCEEDED');
    expect(analysis.bboxMm).not.toBeNull();
    for (const length of Object.values(
      analysis.bboxMm! /* NOSONAR 빼면 tsc 오류 */,
    ))
      expect(length).toBeCloseTo(25.4, 4);
    const [saved] = await context.db
      .select({ id: s.meshAnalyses.id, key: s.meshAnalyses.outputStorageKey })
      .from(s.analysisJobs)
      .innerJoin(
        s.meshAnalyses,
        eq(s.meshAnalyses.id, s.analysisJobs.meshAnalysisId),
      )
      .where(
        and(
          eq(s.analysisJobs.fileId, file!.id),
          eq(s.analysisJobs.trigger, 'OPERATOR_REANALYZE'),
        ),
      );
    expect(saved?.key).toBeTruthy();
    const output = storage.objects.get(saved!.key!)?.bytes; // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    expect(output).toBeDefined();
    for (const length of stlExtents(output! /* NOSONAR 빼면 tsc 오류 */))
      expect(length).toBeCloseTo(25.4, 4);
    expect((await detail()).items[0]).toMatchObject({
      adjustmentMode: 'ENGINE',
      analysisUpdateAvailable: true,
    });

    const adjusted = await adjust([]).expect(200);
    expect(reviewResolutionResponseSchema.parse(adjusted.body)).toMatchObject({
      status: 'ADJUSTED',
      quote: { status: 'QUOTED' },
    });
    const [revision] = await context.db
      .select({
        outputMeshAnalysisId: s.quoteRevisionItems.outputMeshAnalysisId,
        quantity: s.quoteRevisionItems.quantity,
      })
      .from(s.quoteRevisionItems)
      .innerJoin(
        s.quoteRevisions,
        eq(s.quoteRevisions.id, s.quoteRevisionItems.quoteRevisionId),
      )
      .where(
        and(
          eq(s.quoteRevisions.quoteId, task!.quoteId),
          eq(s.quoteRevisions.revisionNo, 2),
        ),
      );
    expect(revision).toMatchObject({
      outputMeshAnalysisId: saved?.id,
      quantity: options.quantity,
    });
  });
});
