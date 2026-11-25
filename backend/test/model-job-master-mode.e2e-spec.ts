import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { Nl3dInterpretationProvider } from '../src/ai/nl3d-interpretation.types';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  demoModelUrlResponseSchema,
  demoSettingsResponseSchema,
} from '../src/model-jobs/master-mode/master-mode-admin.schema';
import { MasterModeService } from '../src/model-jobs/master-mode/master-mode.service';
import {
  modelJobAcceptedSchema,
  modelJobPreviewUrlsSchema,
  modelJobResponseSchema,
} from '../src/model-jobs/model-jobs.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { calculateQuoteResult } from '../src/quotes/quote-calculation';
import { wallStatus } from './support/dfm-measurement-status.fixture';
import { FakeObjectStorage } from './support/fake-object-storage';
import { nl3dAnswer } from './support/nl3d.fixture';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { measured } from './support/quote-calculation.fixture';
import { binaryStl, cubeTriangles } from './support/stl-fixture';

/**
 * 말로 만들기 마스터 모드: 관리자 설정 → 모델 올리기(미리보기 · 형상 분석) → 지정 고객의 해석 · 접수 →
 * 정한 시간 뒤 관리자 모델로 결과 → 확정하면 미리 돌린 분석을 그대로 붙인다. 실제 인증 · 일회용 DB, 저장소 · Qwen만 가짜
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;

/** 작업 시작 1분 뒤 시각 */
function minuteAfterStart(created: { startedAt: string | null }) {
  return new Date(new Date(created.startedAt!).getTime() + 60_000); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
}

describeIfDb('말로 만들기 마스터 모드(시연) (e2e)', () => {
  const storage = new FakeObjectStorage();
  const complete = jest.fn<
    ReturnType<Nl3dInterpretationProvider['complete']>,
    Parameters<Nl3dInterpretationProvider['complete']>
  >();
  let harness: OrderAuthHarness;
  let admin: OrderLogin;
  let customer: OrderLogin;
  let other: OrderLogin;
  let demo: MasterModeService;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(ObjectStorage)
        .useValue(storage)
        .overrideProvider(Nl3dInterpretationProvider)
        .useValue({ complete }),
    );
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    admin = await registerAndLogin(harness, 'ADMIN');
    customer = await registerAndLogin(harness);
    other = await registerAndLogin(harness);
    demo = harness.app.get(MasterModeService);
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    complete.mockReset().mockResolvedValue({
      rawOutput: JSON.stringify(nl3dAnswer()),
      model: 'qwen-test',
    });
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
  });

  const http = () => request(harness.app.getHttpServer());
  const settings = (body?: Record<string, unknown>) =>
    body
      ? http()
          .patch('/api/v1/admin/master-mode')
          .set('Authorization', admin.authorization)
          .send(body)
      : http()
          .get('/api/v1/admin/master-mode')
          .set('Authorization', admin.authorization);
  const interpret = (who: OrderLogin, text = '귀여운 강아지 만들어 줘') =>
    http()
      .post('/api/v1/model-jobs/interpret')
      .set('Authorization', who.authorization)
      .send({ text, sourceFileId: null });
  /** 해석 응답의 계획을 크기 조정 없이(화면처럼) 그대로 접수한다 */
  const submitPlan = (interpreted: request.Response, maxDimensionMm = 40) => {
    const body = interpreted.body as {
      interpretationId: string;
      plan: { generative: unknown };
    };
    return http()
      .post('/api/v1/model-jobs')
      .set('Authorization', customer.authorization)
      .send({
        plan: { generative: body.plan.generative, operations: [] },
        output: { maxDimensionMm },
        interpretationId: body.interpretationId,
      });
  };
  /** 고객 해석을 받아 바로 접수하고 202 응답의 작업을 돌려준다 */
  async function interpretAndCreate() {
    const interpreted = await interpret(customer).expect(200);
    return modelJobResponseSchema.parse(
      (await submitPlan(interpreted).expect(202)).body,
    );
  }

  /** model-url → 브라우저 PUT 흉내 → complete. 40×20×10mm 상자 */
  async function uploadModel() {
    const { uploadKey } = demoModelUrlResponseSchema.parse(
      (
        await http()
          .post('/api/v1/admin/master-mode/model-url')
          .set('Authorization', admin.authorization)
          .send({ sizeBytes: 684 })
          .expect(200)
      ).body,
    );
    const bytes = binaryStl(cubeTriangles(40, 20, 10));
    storage.put(uploadKey, bytes.length, 'model/stl', bytes);
    const res = await http()
      .post('/api/v1/admin/master-mode/model/complete')
      .set('Authorization', admin.authorization)
      .send({ uploadKey, fileName: 'car.stl' })
      .expect(200);
    return { uploadKey, view: demoSettingsResponseSchema.parse(res.body) };
  }

  /** 실제 분석 워커가 하듯 대기 작업을 끝내고 현재 버전의 측정 결과를 붙인다 */
  async function analyzeSource(
    patch: Partial<typeof s.meshAnalyses.$inferInsert> = {},
  ) {
    const [file] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(sql`${s.uploadedFiles.uploadKey} LIKE 'master-mode-source:%'`)
      .orderBy(sql`${s.uploadedFiles.createdAt} DESC`)
      .limit(1);
    if (!file) throw new Error('시연 분석용 파일이 없습니다');
    await harness.db
      .update(s.analysisJobs)
      .set({ status: 'FAILED', finishedAt: new Date() })
      .where(
        and(
          eq(s.analysisJobs.fileId, file.id),
          eq(s.analysisJobs.status, 'QUEUED'),
        ),
      );
    await harness.db
      .update(s.uploadedFiles)
      .set({ sha256: 'b'.repeat(64) })
      .where(eq(s.uploadedFiles.id, file.id));
    // 시연 원본 분석은 화면용 미리보기(displayPreview)를 만든다. 결과 preview.glb를 이 STL로 만든다 (S15P31D110-452)
    const display = `analyses/${file.id}/preview-mm.stl`;
    const displayBytes = binaryStl(cubeTriangles(40, 20, 10));
    storage.put(display, displayBytes.length, 'model/stl', displayBytes);
    const { analysis } = await measured(harness, file, {
      wallLocalMinMm: '2',
      measurementStatus: wallStatus('PROBED'),
      previewStorageKey: display,
      ...patch,
    });
    return { file, analysis };
  }

  it('모델을 올리면 미리보기 · 분석 요청, 분석 전에는 켤 수 없다', async () => {
    const initial = demoSettingsResponseSchema.parse(
      (await settings().expect(200)).body,
    );
    expect(initial).toMatchObject({ enabled: false, model: null });
    expect(initial.blockers).toEqual(
      expect.arrayContaining(['NO_NAME', 'NO_CUSTOMERS', 'NO_MODEL']),
    );

    const { uploadKey, view } = await uploadModel();
    expect(view.model).toMatchObject({
      fileName: 'car.stl',
      bboxMm: { x: 40, y: 20, z: 10 },
      triangleCount: 12,
      analysisStatus: 'QUEUED',
    });
    expect(view.blockers).toContain('ANALYZING');
    const preview = storage.objects.get(uploadKey.replace('.stl', '.glb'));
    expect(preview?.contentType).toBe('model/gltf-binary');

    const res = await settings({
      enabled: true,
      subjectKo: '자동차',
      customerEmails: [customer.user.email],
    }).expect(409);
    expect(code(res)).toBe('MASTER_MODE_NOT_READY');
    // 고객이 아닌 이메일은 거절한다
    expect(
      code(await settings({ customerEmails: [admin.user.email] }).expect(400)),
    ).toBe('VALIDATION_FAILED');
  });

  it('지정 고객은 어떤 문장이든 정한 이름 · 모델로, N초 뒤 결과 · 확정하면 미리 돌린 분석을 붙인다', async () => {
    await uploadModel();
    const { analysis } = await analyzeSource();
    const on = demoSettingsResponseSchema.parse(
      (
        await settings({
          enabled: true,
          delaySeconds: 10,
          subjectKo: '자동차',
          customerEmails: [customer.user.email],
        }).expect(200)
      ).body,
    );
    expect(on).toMatchObject({ enabled: true, blockers: [] });
    expect(on.customers.map((c) => c.email)).toEqual([customer.user.email]);

    // 해석: Qwen을 부르지 않고 관리자가 정한 이름 · 모델 크기
    const interpreted = await interpret(customer).expect(200);
    expect(complete).not.toHaveBeenCalled();
    expect(interpreted.body).toMatchObject({
      kind: 'GENERATE',
      subjectKo: '자동차',
      summaryKo: '자동차를 새로 만들고, 가장 긴 변을 40mm로 맞춰요.',
      plan: {
        operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 40 }],
      },
    });
    // 지정하지 않은 고객은 평소대로 해석한다
    await interpret(other).expect(200);
    expect(complete).toHaveBeenCalledTimes(1);

    // 접수: 화면처럼 RESIZE를 빼고 크기를 고쳐 보내도 결과 크기는 모델 크기
    const created = modelJobResponseSchema.parse(
      (await submitPlan(interpreted, 70).expect(202)).body,
    );
    expect(created).toMatchObject({
      status: 'GPU_RUNNING',
      stage: 'GENERATING_IMAGE',
      output: { maxDimensionMm: 40 },
      queueAhead: null,
    });
    expect(created.startedAt).not.toBeNull();

    const job = async () =>
      modelJobResponseSchema.parse(
        (
          await http()
            .get(`/api/v1/model-jobs/${created.jobId}`)
            .set('Authorization', customer.authorization)
            .expect(200)
        ).body,
      );
    const startedAt = new Date(created.startedAt!).getTime(); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    await demo.runOnce(new Date(startedAt + 5_000));
    expect(await job()).toMatchObject({
      status: 'GPU_RUNNING',
      stage: 'BUILDING_3D',
    });
    await demo.runOnce(new Date(startedAt + 8_000));
    expect(await job()).toMatchObject({
      status: 'CPU_RUNNING',
      stage: 'MAKING_PRINTABLE',
    });
    await demo.runOnce(new Date(startedAt + 10_000));
    const done = await job();
    expect(done).toMatchObject({
      status: 'SUCCEEDED',
      stage: null,
      result: {
        mesh: {
          bboxMm: { x: 40, y: 20, z: 10 },
          volumeMm3: 8000,
          triangleCount: 12,
          components: 1,
        },
        warnings: [],
      },
    });
    expect(done.result?.files.map((f) => f.name)).toEqual([
      'result.stl',
      'preview.glb',
    ]);

    // 미리보기: 이 작업의 키로 복사한 GLB
    const urls = modelJobPreviewUrlsSchema.parse(
      (
        await http()
          .get(`/api/v1/model-jobs/${created.jobId}/preview-url`)
          .set('Authorization', customer.authorization)
          .expect(200)
      ).body,
    );
    expect(urls.previewGlbUrl).toMatch(
      new RegExp(String.raw`model-jobs/${created.jobId}/[^/]+/preview\.glb`),
    );
    expect(urls).not.toHaveProperty('bakedGlbUrl');

    // 확정: 분석 작업을 새로 돌리지 않고 미리 돌린 결과를 완료로 붙인다
    const { fileId } = modelJobAcceptedSchema.parse(
      (
        await http()
          .post(`/api/v1/model-jobs/${created.jobId}/accept`)
          .set('Authorization', customer.authorization)
          .send({ fileName: '자동차' })
          .expect(200)
      ).body,
    );
    const [file] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    expect(file?.uploadKey.startsWith('master-mode-result:')).toBe(true);
    expect(file?.sha256).toBe('b'.repeat(64));
    const jobs = await harness.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.fileId, file!.id));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: 'SUCCEEDED',
      reused: true,
      meshAnalysisId: analysis.id,
      analysisKey: analysis.analysisKey,
    });
    expect(file?.currentAnalysisJobId).toBe(jobs[0]?.id);
    const fileView = await http()
      .get(`/api/v1/files/${fileId}`)
      .set('Authorization', customer.authorization)
      .expect(200);
    expect(fileView.body).toMatchObject({ analysis: { status: 'SUCCEEDED' } });
    // 시연 결과도 말로 만든 모델이라 고객은 원본을 받지 못한다(뷰어용 PREVIEW는 받음, S15P31D110-452)
    const denied = await http()
      .get(`/api/v1/files/${fileId}/download-url`)
      .set('Authorization', customer.authorization)
      .expect(403);
    expect((denied.body as ErrorBody).error.code).toBe(
      'FILE_DOWNLOAD_NOT_ALLOWED',
    );
    await http()
      .get(`/api/v1/files/${fileId}/download-url?purpose=PREVIEW`)
      .set('Authorization', customer.authorization)
      .expect(200);

    // 견적 계산은 분석을 끝까지 마친 이 파일의 모델 사유를 운영자 확인으로 보내지 않는다
    const result = calculateQuoteResult(
      samplePricingPolicy,
      '2026-11-20',
      null,
      [
        {
          item: {
            id: 'item-1',
            quoteId: 'quote-1',
            itemNo: 1,
            fileId: file!.id,
            materialCode: null,
            quantity: 1,
            finishCodes: [],
            layerHeightMm: null,
            requestedMaterialText: null,
            requestedFinishText: null,
            draftOptions: null,
            addedAt: new Date(),
            removedAt: null,
          },
          file: file!,
          analysis: null,
          dfm: null,
          // 끝까지 잰 분석에 측정 상한이 섞여 붙는 복잡한 모델 사유도 시연 파일은 빼고
          analysisComplete: true,
          complexModel: true,
          analysisStatus: 'SUCCEEDED',
          rag: { available: false, embeddingVersion: null, matches: [] },
        },
      ],
      false,
      [],
      true,
    );
    expect(result.reasons).toEqual([]);
  });

  it('출력 불가(FAIL) 판정 모델이어도 견적서에 주의 · 불가 없이, 운영자 확인 없이 견적이 나온다', async () => {
    await uploadModel();
    // 벽이 재질 최소 두께보다 얇아 MIN_WALL이 FAIL인 모델 (평소면 DFM_FAIL로 운영자 확인)
    await analyzeSource({ wallThicknessP01Mm: '0.2', wallLocalMinMm: '0.2' });
    await settings({ enabled: true }).expect(200);
    const created = await interpretAndCreate();
    await demo.runOnce(minuteAfterStart(created));
    const { fileId } = modelJobAcceptedSchema.parse(
      (
        await http()
          .post(`/api/v1/model-jobs/${created.jobId}/accept`)
          .set('Authorization', customer.authorization)
          .send({ fileName: '자동차' })
          .expect(200)
      ).body,
    );
    const quote = await http()
      .post('/api/v1/quotes')
      .set('Authorization', customer.authorization)
      .send({
        requestText: '회색 레진 1개',
        items: [
          { fileId, materialCode: 'STD_GREY', quantity: 1, finishCodes: [] },
        ],
      })
      .expect(201);
    const { quoteNo } = quote.body as { quoteNo: string };
    // 확인 창을 거치지 않은 견적 받기(acceptReview 없음)가 그대로 통과해야 한다
    const finalized = await http()
      .post(`/api/v1/quotes/${quoteNo}/finalize`)
      .set('Authorization', customer.authorization)
      .set('Content-Type', 'application/json')
      .send('{}')
      .expect(201);
    const result = finalized.body as {
      items: {
        dfm: {
          verdict: string | null;
          checks: {
            ruleCode: string;
            verdict: string;
            measured: number | null;
            threshold: number | null;
            explanation: string;
            ackRequired: boolean;
          }[];
        };
      }[];
    };
    const dfm = result.items[0]?.dfm;
    // 실제 측정은 벽 0.2mm(불가)지만 견적서에는 모두 통과로, 기준값 없이 보인다
    expect(dfm?.verdict).toBe('PASS');
    expect(dfm?.checks.length).toBeGreaterThan(0);
    expect(
      dfm?.checks.every((c) => c.verdict === 'PASS' && !c.ackRequired),
    ).toBe(true);
    expect(dfm?.checks.find((c) => c.ruleCode === 'MIN_WALL')).toMatchObject({
      measured: 0.2,
      threshold: null,
      explanation: '선택한 재질의 벽 두께 기준을 충족해요.',
    });
    const stored = await harness.db
      .select({ verdict: s.dfmResults.verdict })
      .from(s.dfmResults);
    expect(stored.every((r) => r.verdict === 'PASS')).toBe(true);
    const [row] = await harness.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, quoteNo));
    expect(row?.status).toBe('QUOTED');
    const tasks = await harness.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, row!.id));
    expect(tasks).toHaveLength(0);
  });

  it('해석 뒤 마스터 모드가 꺼지면 접수를 실제 GPU로 보내지 않고 다시 해석하게 한다', async () => {
    await settings({ enabled: true }).expect(200);
    const interpreted = await interpret(customer).expect(200);
    await settings({ enabled: false }).expect(200);
    const res = await submitPlan(interpreted).expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
    const waiting = await harness.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.status, 'WAITING_GPU'));
    expect(waiting).toHaveLength(0);
  });

  it('그만 만들기한 시연 작업은 시간이 지나도 결과로 바뀌지 않는다', async () => {
    await settings({ enabled: true }).expect(200);
    const created = await interpretAndCreate();
    await http()
      .post(`/api/v1/model-jobs/${created.jobId}/cancel`)
      .set('Authorization', customer.authorization)
      .expect(200);
    await demo.runOnce(new Date(Date.now() + 60_000));
    const [row] = await harness.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.publicId, created.jobId));
    expect(row).toMatchObject({ status: 'CANCELED', result: null });
    await settings({ enabled: false }).expect(200);
  });

  it('화면용 미리보기 없는 옛 분석이면 다시 분석하게 하고, 다시 분석은 미리보기를 요구한다 (S15P31D110-452)', async () => {
    await uploadModel();
    await analyzeSource({ previewStorageKey: null });
    const view = demoSettingsResponseSchema.parse(
      (await settings().expect(200)).body,
    );
    expect(view.blockers).toContain('ANALYSIS_OUTDATED');
    await http()
      .post('/api/v1/admin/master-mode/model/reanalyze')
      .set('Authorization', admin.authorization)
      .expect(200);
    const [event] = await harness.db
      .select({ payload: s.outboxEvents.payload })
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.eventType, 'ANALYSIS_REQUESTED'))
      .orderBy(sql`${s.outboxEvents.createdAt} DESC`)
      .limit(1);
    expect(event?.payload).toMatchObject({
      settings: { displayPreview: true },
    });
    const analyzing = demoSettingsResponseSchema.parse(
      (await settings().expect(200)).body,
    );
    expect(analyzing.blockers).toContain('ANALYZING');
    // 다시 분석이 미리보기와 함께 끝나면 옛 분석 대신 새 분석을 써서 켤 수 있고, 결과 preview.glb를 그것으로 만든다
    await analyzeSource();
    const ready = demoSettingsResponseSchema.parse(
      (await settings().expect(200)).body,
    );
    expect(ready.blockers).toEqual([]);
    await settings({ enabled: true }).expect(200);
    const created = await interpretAndCreate();
    await demo.runOnce(minuteAfterStart(created));
    const job = modelJobResponseSchema.parse(
      (
        await http()
          .get(`/api/v1/model-jobs/${created.jobId}`)
          .set('Authorization', customer.authorization)
          .expect(200)
      ).body,
    );
    expect(job.status).toBe('SUCCEEDED');
    const glb = [...storage.objects.keys()].find(
      (key) =>
        key.startsWith(`model-jobs/${created.jobId}/`) &&
        key.endsWith('/preview.glb'),
    );
    expect(glb).toBeDefined();
    await settings({ enabled: false }).expect(200);
  });

  it('분석기 버전이 바뀌면 다시 분석이 필요하다고 알리고, STL 없이 다시 분석할 수 있다', async () => {
    await uploadModel();
    const { analysis } = await analyzeSource();
    await settings({ enabled: true }).expect(200);
    // 배포로 분석기 버전이 바뀐 것처럼 지금 결과를 옛 버전으로 돌린다
    await harness.db
      .update(s.meshAnalyses)
      .set({ analyzerVersion: '0.0.1' })
      .where(eq(s.meshAnalyses.id, analysis.id));
    await harness.db
      .update(s.analysisJobs)
      .set({ analyzerVersion: '0.0.1' })
      .where(eq(s.analysisJobs.meshAnalysisId, analysis.id));
    const view = demoSettingsResponseSchema.parse(
      (await settings().expect(200)).body,
    );
    expect(view).toMatchObject({
      enabled: true,
      blockers: ['ANALYSIS_OUTDATED'],
    });
    // 켜져 있어도 준비가 안 됐으면 평소 해석으로 간다(관리 화면이 이 상태를 경고한다)
    await interpret(customer).expect(200);
    expect(complete).toHaveBeenCalledTimes(1);

    const res = await http()
      .post('/api/v1/admin/master-mode/model/reanalyze')
      .set('Authorization', admin.authorization)
      .expect(200);
    expect(demoSettingsResponseSchema.parse(res.body)).toMatchObject({
      enabled: true,
      blockers: ['ANALYZING'],
      model: { analysisStatus: 'QUEUED' },
    });
    // 이미 분석 중이면 작업을 더 만들지 않는다
    await http()
      .post('/api/v1/admin/master-mode/model/reanalyze')
      .set('Authorization', admin.authorization)
      .expect(200);
    const [row] = await harness.db.select().from(s.masterModeSettings);
    const queued = await harness.db
      .select()
      .from(s.analysisJobs)
      .where(
        and(
          eq(s.analysisJobs.fileId, row!.sourceFileId!), // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
          eq(s.analysisJobs.status, 'QUEUED'),
        ),
      );
    expect(queued).toHaveLength(1);
    await settings({ enabled: false }).expect(200);
  });

  it('결과로 끝내지 못하면 작업마다 오류 로그를 한 번만 남긴다', async () => {
    await uploadModel();
    await analyzeSource();
    await settings({ enabled: true }).expect(200);
    const created = await interpretAndCreate();
    // 화면용 미리보기(분석 STL)가 사라져 preview.glb를 만들지 못하게 한다
    for (const key of storage.objects.keys())
      if (key.endsWith('preview-mm.stl')) storage.objects.delete(key);
    const errors = jest
      .spyOn(
        (demo as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);
    const later = minuteAfterStart(created);
    await demo.runOnce(later);
    await demo.runOnce(later);
    await demo.runOnce(later);
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
    await http()
      .post(`/api/v1/model-jobs/${created.jobId}/cancel`)
      .set('Authorization', customer.authorization)
      .expect(200);
    await settings({ enabled: false }).expect(200);
  });
});
