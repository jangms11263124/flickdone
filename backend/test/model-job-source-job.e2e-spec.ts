import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../src/db/schema';
import { Nl3dInterpretationProvider } from '../src/ai/nl3d-interpretation.types';
import {
  gpuClaimResponseSchema,
  gpuTransferUrlsResponseSchema,
} from '../src/model-jobs/gpu-jobs.schema';
import { modelJobResponseSchema } from '../src/model-jobs/model-jobs.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { NL3D_HOLE, interpreted, nl3dAnswer } from './support/nl3d.fixture';
import {
  createOrderAuthHarness,
  createServiceClient,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * 178: 다 만든 결과를 원본으로 다시 고치기 (`sourceJobId`, docs/ai/213-nl3d-contract.md 8.2).
 * 실제 인증·일회용 PostgreSQL. 저장소는 메모리 가짜, Qwen은 대역, GPU 워커는 HTTP 호출로 흉내 낸다.
 * CPU 워커가 원본 작업의 result.stl을 읽는 쪽은 backend/worker/tests/test_nl3d_worker.py가 확인한다
 */
let context: OrderAuthHarness;
let worker: string;
const storage = new FakeObjectStorage();
const complete = jest.fn<
  ReturnType<Nl3dInterpretationProvider['complete']>,
  Parameters<Nl3dInterpretationProvider['complete']>
>();
const api = () => request(context.app.getHttpServer());
const code = (body: unknown) =>
  (body as { error: { code: string } }).error.code;
const SHAPE = {
  generative: { mode: 'SHAPE_EDIT', promptEn: 'Spread only the wings wide.' },
  operations: [],
};
const BBOX = { x: 26.1, y: 22.4, z: 40 };

type Status = (typeof s.modelJobStatus.enumValues)[number];

/** CPU 워커가 저장하는 모양의 결과를 가진 생성 작업 (원본으로 쓸 작업) */
async function sourceJob(
  owner: OrderLogin,
  {
    status = 'SUCCEEDED',
    withPrint = true,
    plan = {
      generative: { mode: 'GENERATE', promptEn: 'A small toy box.' },
      operations: [],
    },
    parent = null,
  }: {
    status?: Status;
    withPrint?: boolean;
    plan?: Record<string, unknown>;
    /** 이 작업의 원본 작업 내부 id. 있으면 편집 작업이다 */
    parent?: string | null;
  } = {},
) {
  const id = randomUUID();
  const jobId = `mjb_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
  const key = (name: string) => `model-jobs/${jobId}/${randomUUID()}/${name}`;
  const print = {
    name: 'result.stl',
    role: 'PRINT',
    contentType: 'model/stl',
    key: key('result.stl'),
    sizeBytes: 8_123_456,
    sha256: 'a'.repeat(64),
  };
  await context.db.insert(s.modelJobs).values({
    id,
    publicId: jobId,
    customerId: owner.user.id,
    kind: parent
      ? (((plan.generative as { mode?: string } | null)?.mode ??
          'PRECISE_EDIT') as 'SHAPE_EDIT' | 'PRECISE_EDIT')
      : 'GENERATE',
    sourceJobId: parent,
    plan,
    output: { maxDimensionMm: 40, minWallMm: 0.6 },
    status,
    jobDeadlineAt: new Date(Date.now() + 30 * 60_000),
    result: {
      files: withPrint ? [print] : [],
      mesh: {
        bboxMm: BBOX,
        volumeMm3: 9120.5,
        triangleCount: 300000,
        isWatertight: true,
        components: 1,
      },
      dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
      warnings: [],
    },
  });
  return { id, jobId, printKey: print.key };
}

const create = (owner: OrderLogin, body: object) =>
  api()
    .post('/api/v1/model-jobs')
    .set('Authorization', owner.authorization)
    .send(body);
const interpret = (owner: OrderLogin, body: object) =>
  api()
    .post('/api/v1/model-jobs/interpret')
    .set('Authorization', owner.authorization)
    .send(body);
const gpu = (path: string, body: object = {}) =>
  api()
    .post(`/api/v1/internal/gpu/jobs/${path}`)
    .set('Authorization', worker)
    .send(body);

describe('자연어 3D 다 만든 결과 다시 고치기 sourceJobId (e2e)', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(ObjectStorage)
        .useValue(storage)
        .overrideProvider(Nl3dInterpretationProvider)
        .useValue({ complete }),
    );
    worker = (await createServiceClient(context, ['GPU_WORKER'])).authorization;
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    storage.reset();
    complete.mockReset();
    await context.db.delete(s.rateLimitCounters);
    // GPU 대기열을 비워 claim이 이 시험의 작업을 집게 한다
    await context.db
      .update(s.modelJobs)
      .set({ status: 'CANCELED', finishedAt: new Date() })
      .where(
        sql`${s.modelJobs.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`,
      );
  });

  it('해석은 원본 작업의 결과 크기(mm STL)를 Qwen에 보낸다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await sourceJob(owner);
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(
        nl3dAnswer({ kind: 'PRECISE_EDIT', plan: NL3D_HOLE }),
      ),
      model: '시험 모델',
    });
    await interpret(owner, {
      text: '윗면에 지름 5mm 구멍 뚫어 줘',
      sourceFileId: null,
      sourceJobId: jobId,
    }).expect(200);
    // 원본이 무엇인지도 보낸다. 생성 계획에 subject가 없으면 생성 문장을 쓴다
    expect(complete.mock.calls[0]?.[0].source).toEqual({
      format: 'STL',
      unit: 'MM',
      bboxMm: BBOX,
      subject: 'A small toy box.',
    });
  });

  it('정밀 편집 결과를 고치면 원본 사슬을 따라 생성 작업의 대상을 보낸다', async () => {
    const owner = await registerAndLogin(context);
    const generated = await sourceJob(owner, {
      plan: {
        generative: {
          mode: 'GENERATE',
          promptEn: 'A cute baby cat figurine as a single object.',
          subject: 'baby cat',
          openings: [],
        },
        operations: [],
      },
    });
    // 바꾼 내용만 적힌 형태 편집(대상 없음) → 그 결과에 구멍을 뚫은 정밀 편집
    const shaped = await sourceJob(owner, {
      plan: {
        generative: {
          mode: 'SHAPE_EDIT',
          promptEn: 'Make both ears on the head slightly larger.',
        },
        operations: [],
      },
      parent: generated.id,
    });
    const holed = await sourceJob(owner, {
      plan: NL3D_HOLE,
      parent: shaped.id,
    });
    // 409·410은 고칠 원본 작업만 본다. 거슬러 올라간 작업은 계획만 읽는다
    await context.db
      .update(s.modelJobs)
      .set({ result: null })
      .where(eq(s.modelJobs.id, generated.id));
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(
        nl3dAnswer({
          kind: 'SHAPE_EDIT',
          plan: {
            generative: {
              mode: 'SHAPE_EDIT',
              promptEn: 'Make the tail point upward.',
            },
            operations: [],
          },
        }),
      ),
      model: '시험 모델',
    });
    await interpret(owner, {
      text: '꼬리를 위로 올려 줘',
      sourceFileId: null,
      sourceJobId: holed.jobId,
    }).expect(200);
    expect(complete.mock.calls[0]?.[0].source).toEqual({
      format: 'STL',
      unit: 'MM',
      bboxMm: BBOX,
      subject: 'baby cat',
    });
  });

  it('만든 결과를 고치는 중 새로 만들기로 해석되면 지금 모양을 빼라고 안내한다 (369)', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await sourceJob(owner);
    complete.mockResolvedValue({
      rawOutput: JSON.stringify(nl3dAnswer()),
      model: '시험 모델',
    });
    const res = await interpret(owner, {
      text: '다른 고양이로 다시 만들어줘',
      sourceFileId: null,
      sourceJobId: jobId,
    }).expect(200);
    const message = '새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요.';
    expect(res.body).toMatchObject({
      kind: 'UNSUPPORTED',
      summaryKo: message,
      plan: null,
      questionsKo: [],
      warnings: [{ code: 'NEW_MODEL_NEEDS_RESET', message }],
    });
    // 서버 판단용 원본 종류는 Qwen에 보내지 않는다(공급자가 text·source만 고른다)
    expect(complete.mock.calls[0]?.[0].sourceOrigin).toBe('MODEL_JOB');
  });

  it('해석 원본 오류: 둘 다 400, 남의 작업 404, 다 만들지 않음 409, 결과 없음 410', async () => {
    const owner = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const done = await sourceJob(owner);
    const running = await sourceJob(owner, { status: 'CPU_RUNNING' });
    const empty = await sourceJob(owner, { withPrint: false });
    const text = '구멍 뚫어 줘';
    await interpret(owner, {
      text,
      sourceFileId: 'fil_any',
      sourceJobId: done.jobId,
    }).expect(400);
    expect(
      code(
        (
          await interpret(other, {
            text,
            sourceFileId: null,
            sourceJobId: done.jobId,
          }).expect(404)
        ).body,
      ),
    ).toBe('NOT_FOUND');
    expect(
      code(
        (
          await interpret(owner, {
            text,
            sourceFileId: null,
            sourceJobId: running.jobId,
          }).expect(409)
        ).body,
      ),
    ).toBe('MODEL_JOB_NOT_SUCCEEDED');
    expect(
      code(
        (
          await interpret(owner, {
            text,
            sourceFileId: null,
            sourceJobId: empty.jobId,
          }).expect(410)
        ).body,
      ),
    ).toBe('MODEL_JOB_RESULT_GONE');
    expect(complete).not.toHaveBeenCalled();
  });

  it('정밀 편집은 원본 작업으로 접수돼 CPU 단계로 가고 조회에 sourceJobId가 있다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId: base } = await sourceJob(owner);
    const res = await create(owner, {
      plan: NL3D_HOLE,
      sourceJobId: base,
    }).expect(202);
    const job = modelJobResponseSchema.parse(res.body);
    expect(job).toMatchObject({
      kind: 'PRECISE_EDIT',
      status: 'WAITING_CPU',
      sourceFileId: null,
      sourceJobId: base,
    });
    const [row] = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.publicId, job.jobId));
    const [outbox] = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, row!.id));
    expect(outbox?.eventType).toBe('MODEL_JOB_CPU_REQUESTED');
    const fetched = modelJobResponseSchema.parse(
      (
        await api()
          .get(`/api/v1/model-jobs/${job.jobId}`)
          .set('Authorization', owner.authorization)
          .expect(200)
      ).body,
    );
    expect(fetched.sourceJobId).toBe(base);
  });

  it('형태 편집은 GPU가 원본 작업의 result.stl을 STL·MM으로 받는다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId: base, printKey } = await sourceJob(owner);
    const job = modelJobResponseSchema.parse(
      (
        await create(
          owner,
          interpreted(context.app, owner.user.id, {
            plan: SHAPE,
            sourceJobId: base,
          }),
        ).expect(202)
      ).body,
    );
    expect(job).toMatchObject({ kind: 'SHAPE_EDIT', status: 'WAITING_GPU' });
    const claim = gpuClaimResponseSchema.parse(
      (await gpu('claim', { workerId: 'l40s-1', loaded: null }).expect(200))
        .body,
    );
    expect(claim.jobId).toBe(job.jobId);
    expect(claim.source).toEqual({ format: 'STL', unit: 'MM' });
    const urls = gpuTransferUrlsResponseSchema.parse(
      (
        await gpu(`${claim.jobId}/transfer-urls`, {
          attemptId: claim.attemptId,
        }).expect(200)
      ).body,
    );
    expect(urls.sourceGetUrl).toContain(printKey);
    const signed = storage.calls.find(
      (call) => call.op === 'presignGet' && call.key === printKey,
    );
    expect(signed?.options?.contentType).toBe('model/stl');

    // 접수 뒤 원본 결과가 사라지면 GPU 워커는 410을 받아 원본을 읽을 수 없다고 보고한다
    await context.db
      .update(s.modelJobs)
      .set({ result: { files: [] } })
      .where(eq(s.modelJobs.publicId, base));
    expect(
      code(
        (
          await gpu(`${claim.jobId}/transfer-urls`, {
            attemptId: claim.attemptId,
          }).expect(410)
        ).body,
      ),
    ).toBe('MODEL_JOB_RESULT_GONE');
  });

  it('접수 원본 오류: 둘 다·생성에 원본 400, 남의 작업 404, 다 만들지 않음 409, 결과 없음 410', async () => {
    const owner = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const done = await sourceJob(owner);
    const failed = await sourceJob(owner, { status: 'FAILED' });
    const empty = await sourceJob(owner, { withPrint: false });
    const file = randomUUID();
    await context.db.insert(s.uploadedFiles).values({
      id: file,
      publicId: `fil_${file.slice(0, 18)}`,
      ownerId: owner.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      uploadKey: `uploads/${file}`,
      storageKey: `files/${file}`,
    });
    const both = await create(owner, {
      plan: NL3D_HOLE,
      sourceFileId: `fil_${file.slice(0, 18)}`,
      sourceJobId: done.jobId,
    }).expect(400);
    expect(code(both.body)).toBe('VALIDATION_FAILED');
    await create(
      owner,
      interpreted(context.app, owner.user.id, {
        plan: {
          generative: { mode: 'GENERATE', promptEn: 'A small toy box.' },
          operations: [],
        },
        output: { maxDimensionMm: 40 },
        sourceJobId: done.jobId,
      }),
    ).expect(400);
    expect(
      code(
        (await create(other, { plan: NL3D_HOLE, sourceJobId: done.jobId }))
          .body,
      ),
    ).toBe('NOT_FOUND');
    const notDone = await create(owner, {
      plan: NL3D_HOLE,
      sourceJobId: failed.jobId,
    }).expect(409);
    expect(code(notDone.body)).toBe('MODEL_JOB_NOT_SUCCEEDED');
    expect(
      (notDone.body as { error: { details: { status: string } } }).error.details
        .status,
    ).toBe('FAILED');
    expect(
      code(
        (
          await create(owner, {
            plan: NL3D_HOLE,
            sourceJobId: empty.jobId,
          }).expect(410)
        ).body,
      ),
    ).toBe('MODEL_JOB_RESULT_GONE');
    const made = await context.db
      .select()
      .from(s.modelJobs)
      .where(
        sql`${s.modelJobs.customerId} IN (${owner.user.id}, ${other.user.id}) AND ${s.modelJobs.sourceJobId} IS NOT NULL`,
      );
    expect(made).toHaveLength(0);
  });
});
