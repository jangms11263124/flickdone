import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../src/db/schema';
import { modelJobResponseSchema } from '../src/model-jobs/model-jobs.schema';
import { MODEL_JOB_CPU_REQUESTED } from '../src/model-jobs/model-jobs.service';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { interpreted } from './support/nl3d.fixture';

let context: OrderAuthHarness;
const DRAGON = {
  generative: {
    mode: 'GENERATE',
    promptEn: 'A cute baby dragon figurine sitting.',
  },
  operations: [{ op: 'KEYRING_LOOP' }],
};
const HOLE = {
  generative: null,
  operations: [{ op: 'HOLE', face: 'TOP', diameterMm: 5, through: true }],
};
const generate = { plan: DRAGON, output: { maxDimensionMm: 40 } };

const send = (customer: OrderLogin, body: unknown, key?: string) => {
  const pending = request(context.app.getHttpServer())
    .post('/api/v1/model-jobs')
    .set('Authorization', customer.authorization)
    .send(body as object); // NOSONAR 단언을 빼면 tsc 오류(unknown은 send 인자가 될 수 없음)
  return key ? pending.set('Idempotency-Key', key) : pending;
};
/** 생성형 계획은 /interpret를 거친 것처럼 해석 ID를 붙여 보낸다 */
const post = (customer: OrderLogin, body: unknown, key?: string) =>
  send(
    customer,
    interpreted(context.app, customer.user.id, body as object),
    key,
  );
const get = (customer: OrderLogin, jobId: string) =>
  request(context.app.getHttpServer())
    .get(`/api/v1/model-jobs/${jobId}`)
    .set('Authorization', customer.authorization);
const cancel = (customer: OrderLogin, jobId: string) =>
  request(context.app.getHttpServer())
    .post(`/api/v1/model-jobs/${jobId}/cancel`)
    .set('Authorization', customer.authorization);
const job = (body: unknown) => modelJobResponseSchema.parse(body);
const code = (body: unknown) =>
  (body as { error: { code: string } }).error.code;

async function modelFile(
  owner: OrderLogin,
  patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
) {
  const id = randomUUID();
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
      originalName: 'part.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    })
    .returning();
  if (!file) throw new Error('테스트 파일 생성 실패');
  return file;
}

describe('자연어 3D 작업 API — 실제 인증·일회용 PostgreSQL, GPU·CPU 워커 없음', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness();
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('생성 계획은 GPU 대기로 접수하고 같은 내용으로 조회된다', async () => {
    const customer = await registerAndLogin(context);
    const created = job((await post(customer, generate).expect(202)).body);
    expect(created).toMatchObject({
      kind: 'GENERATE',
      status: 'WAITING_GPU',
      stage: null,
      sourceFileId: null,
      result: null,
      failure: null,
      output: { maxDimensionMm: 40, minWallMm: 0.6 },
    });
    expect(created.jobId).toMatch(/^mjb_/);
    expect(created.plan.operations).toEqual([{ op: 'KEYRING_LOOP' }]);
    expect(job((await get(customer, created.jobId).expect(200)).body)).toEqual(
      created,
    );
    const events = await context.db.select().from(s.outboxEvents);
    expect(
      events.filter((e) => e.eventType === MODEL_JOB_CPU_REQUESTED),
    ).toEqual([]);
  });

  it('정밀 편집은 본인 파일로 CPU 대기와 outbox 요청을 같이 만든다', async () => {
    const customer = await registerAndLogin(context);
    const file = await modelFile(customer);
    const created = job(
      (
        await post(customer, {
          plan: HOLE,
          sourceFileId: file.publicId,
          output: { minWallMm: 0.8 },
        }).expect(202)
      ).body,
    );
    expect(created).toMatchObject({
      kind: 'PRECISE_EDIT',
      status: 'WAITING_CPU',
      sourceFileId: file.publicId,
      output: { minWallMm: 0.8 },
      // GPU 대기열에 서지 않고, CPU가 점유하기 전이다
      queueAhead: null,
      startedAt: null,
    });
    const [row] = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.publicId, created.jobId));
    const events = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, row!.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: MODEL_JOB_CPU_REQUESTED,
      status: 'PENDING',
      payload: { jobPublicId: created.jobId },
    });
  });

  it.each([
    ['크기 없는 생성', { plan: DRAGON }, 'output.maxDimensionMm'],
    ['원본 없는 편집', { plan: HOLE }, 'sourceFileId'],
    [
      '깊이와 관통을 같이 보낸 구멍',
      {
        plan: {
          generative: null,
          operations: [
            { op: 'HOLE', diameterMm: 3, depthMm: 2, through: true },
          ],
        },
        sourceFileId: 'fil_x',
      },
      'plan.operations.0.depthMm',
    ],
    [
      '범위를 넘은 지름',
      {
        plan: {
          generative: null,
          operations: [{ op: 'HOLE', diameterMm: 60, through: true }],
        },
        sourceFileId: 'fil_x',
      },
      'plan.operations.0.diameterMm',
    ],
    [
      '짧은 영어 프롬프트',
      {
        plan: { generative: { mode: 'GENERATE', promptEn: 'dragon' } },
        output: { maxDimensionMm: 40 },
      },
      'plan.generative.promptEn',
    ],
  ])('%s는 400 VALIDATION_FAILED', async (_name, body, path) => {
    const customer = await registerAndLogin(context);
    const response = await post(customer, body).expect(400);
    expect(code(response.body)).toBe('VALIDATION_FAILED');
    const fields = (
      response.body as { error: { details: { fields: { path: string }[] } } }
    ).error.details.fields.map((field) => field.path);
    expect(fields).toContain(path);
    expect(
      await context.db
        .select()
        .from(s.modelJobs)
        .where(eq(s.modelJobs.customerId, customer.user.id)),
    ).toEqual([]);
  });

  it('해석 없이·남의 해석으로·문장을 바꿔 보낸 생성 계획은 400이고 작업이 생기지 않는다 (227 후속)', async () => {
    const customer = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const signed = interpreted(context.app, customer.user.id, generate);
    const cases = [
      generate,
      { ...generate, interpretationId: 'int_A1b2C3d4E5' },
      interpreted(context.app, other.user.id, generate),
      {
        ...signed,
        plan: {
          ...DRAGON,
          generative: {
            ...DRAGON.generative,
            promptEn: 'A realistic gun replica for display.',
          },
        },
      },
      {
        ...signed,
        plan: {
          ...DRAGON,
          generative: { ...DRAGON.generative, subject: 'gun' },
        },
      },
    ];
    for (const body of cases) {
      const response = await send(customer, body).expect(400);
      expect(response.body).toMatchObject({
        error: {
          code: 'VALIDATION_FAILED',
          details: {
            fields: [expect.objectContaining({ path: 'interpretationId' })],
          },
        },
      });
    }
    expect(
      await context.db
        .select()
        .from(s.modelJobs)
        .where(eq(s.modelJobs.customerId, customer.user.id)),
    ).toEqual([]);
    // 화면이 고치는 크기·키링 고리는 해석과 달라도 받는다
    await send(customer, {
      ...signed,
      plan: { ...DRAGON, operations: [] },
      output: { maxDimensionMm: 60 },
    }).expect(202);
  });

  it('생성 계획의 열린 면은 그대로 저장되고, 해석과 다르게 바꾸거나 형태 편집에 붙이면 400 (311)', async () => {
    const customer = await registerAndLogin(context);
    const cup = {
      ...generate,
      plan: {
        ...DRAGON,
        generative: { ...DRAGON.generative, openings: ['TOP'] },
      },
    };
    const signed = interpreted(context.app, customer.user.id, cup);
    for (const openings of [[], ['TOP', 'BOTTOM']])
      await send(customer, {
        ...signed,
        plan: {
          ...cup.plan,
          generative: { ...cup.plan.generative, openings },
        },
      }).expect(400);
    await send(customer, {
      ...signed,
      plan: {
        ...cup.plan,
        generative: { ...cup.plan.generative, openings: ['TOP', 'TOP'] },
      },
    }).expect(400);
    const created = job((await send(customer, signed).expect(202)).body);
    expect(created.plan.generative).toMatchObject({ openings: ['TOP'] });
    const [row] = await context.db
      .select({ plan: s.modelJobs.plan })
      .from(s.modelJobs)
      .where(eq(s.modelJobs.customerId, customer.user.id));
    expect(row?.plan).toMatchObject({ generative: { openings: ['TOP'] } });
  });

  it('해석 ID 없이 다시 보낸 같은 생성 계획은 앞 작업의 해석으로 받는다 (다시 만들기)', async () => {
    const customer = await registerAndLogin(context);
    const first = job((await post(customer, generate).expect(202)).body);
    await cancel(customer, first.jobId).expect(200);
    const again = job((await send(customer, generate).expect(202)).body);
    const rows = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.customerId, customer.user.id));
    const ids = new Map(
      rows.map((row) => [row.publicId, row.interpretationId]),
    );
    expect(ids.get(again.jobId)).toBe(ids.get(first.jobId));
    expect(ids.get(first.jobId)).toMatch(/^int_\w+\.[\w-]{43}$/);
  });

  it('남의 파일·삭제된 파일·업로드 중인 파일은 편집할 수 없다', async () => {
    const customer = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const cases = [
      [await modelFile(other), 404, 'NOT_FOUND'],
      [
        await modelFile(customer, { deletedAt: new Date() }),
        410,
        'FILE_DELETED',
      ],
      [await modelFile(customer, { status: 'UPLOADING' }), 422, 'FILE_INVALID'],
    ] as const;
    for (const [file, status, expected] of cases) {
      const response = await post(customer, {
        plan: HOLE,
        sourceFileId: file.publicId,
      }).expect(status);
      expect(code(response.body)).toBe(expected);
    }
  });

  it('남의 작업은 조회·취소 모두 없는 작업과 같은 404', async () => {
    const owner = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const created = job((await post(owner, generate).expect(202)).body);
    expect(code((await get(other, created.jobId).expect(404)).body)).toBe(
      'NOT_FOUND',
    );
    await cancel(other, created.jobId).expect(404);
    await get(owner, 'mjb_none').expect(404);
    const [row] = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.publicId, created.jobId));
    expect(row?.status).toBe('WAITING_GPU');
  });

  it('진행 중 작업이 있으면 409, 취소하면 다시 접수할 수 있다', async () => {
    const customer = await registerAndLogin(context);
    const first = job((await post(customer, generate).expect(202)).body);
    expect(code((await post(customer, generate).expect(409)).body)).toBe(
      'MODEL_JOB_IN_PROGRESS',
    );
    const canceled = job(
      (await cancel(customer, first.jobId).expect(200)).body,
    );
    expect(canceled.status).toBe('CANCELED');
    expect(canceled.finishedAt).not.toBeNull();
    expect(code((await cancel(customer, first.jobId).expect(409)).body)).toBe(
      'MODEL_JOB_FINISHED',
    );
    await post(customer, generate).expect(202);
  });

  it('동시에 두 번 접수해도 진행 중 작업은 하나만 생긴다', async () => {
    const customer = await registerAndLogin(context);
    const responses = await Promise.all([
      post(customer, generate),
      post(customer, generate),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([202, 409]);
    const rows = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.customerId, customer.user.id));
    expect(rows).toHaveLength(1);
  });

  it('같은 Idempotency-Key 재요청은 처음 응답을 돌려주고 작업을 더 만들지 않는다', async () => {
    const customer = await registerAndLogin(context);
    const key = randomUUID();
    const first = await post(customer, generate, key).expect(202);
    const again = await post(customer, generate, key).expect(202);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(job(again.body).jobId).toBe(job(first.body).jobId);
    const rows = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.customerId, customer.user.id));
    expect(rows).toHaveLength(1);
  });

  it('결과의 저장소 키·로컬 경로·내부 보고서는 고객 응답에 나가지 않는다', async () => {
    const customer = await registerAndLogin(context);
    const created = job((await post(customer, generate).expect(202)).body);
    await context.db
      .update(s.modelJobs)
      .set({
        status: 'SUCCEEDED',
        finishedAt: new Date(),
        gpuOutput: { bakedKey: 'model-jobs/x/baked.glb' },
        result: {
          files: [
            {
              name: 'result.stl',
              role: 'PRINT',
              contentType: 'model/stl',
              sizeBytes: 84,
              sha256: 'a'.repeat(64),
              key: 'model-jobs/x/result.stl',
              path: '/work/jobs/x/result.stl',
            },
          ],
          mesh: {
            bboxMm: { x: 40, y: 20, z: 30 },
            volumeMm3: 100,
            triangleCount: 12,
            isWatertight: true,
            components: 1,
          },
          dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
          warnings: [],
          printable: { voxel_mm: 0.1 },
        },
      })
      .where(eq(s.modelJobs.publicId, created.jobId));
    const body = (await get(customer, created.jobId).expect(200)).body as {
      result: unknown;
    };
    const text = JSON.stringify(body);
    expect(text).not.toContain('model-jobs/');
    expect(text).not.toContain('/work/');
    expect(text).not.toContain('printable');
    expect(text).not.toContain('bakedKey');
    expect(job(body).result?.files).toEqual([
      {
        name: 'result.stl',
        role: 'PRINT',
        contentType: 'model/stl',
        sizeBytes: 84,
      },
    ]);
  });

  it('실패 상세는 공개 키만 내보내고, 모양이 틀린 키가 있어도 실패 자체는 보인다', async () => {
    const customer = await registerAndLogin(context);
    const created = job((await post(customer, generate).expect(202)).body);
    const failWith = async (details: unknown) => {
      await context.db
        .update(s.modelJobs)
        .set({
          status: 'FAILED',
          finishedAt: new Date(),
          failure: {
            code: 'PLAN_INVALID',
            message: '계획이 허용 범위를 벗어났어요.',
            retryable: false,
            attemptId: randomUUID(),
            detail: 'worker raw text',
            details,
          },
        })
        .where(eq(s.modelJobs.publicId, created.jobId));
      return (
        (await get(customer, created.jobId).expect(200)).body as {
          failure: unknown;
        }
      ).failure;
    };
    const fields = [
      { path: 'plan.operations.0.holeDiameterMm', reason: '2~10' },
    ];
    expect(
      await failWith({
        fields,
        operationIndex: 0,
        dfmPreview: { verdict: 'FAIL' },
      }),
    ).toEqual({
      code: 'PLAN_INVALID',
      message: '계획이 허용 범위를 벗어났어요.',
      retryable: false,
      details: { fields, operationIndex: 0 },
    });
    // 경로·사유 쌍(파이썬 튜플)처럼 모양이 틀린 키는 그 키만 버린다
    expect(
      await failWith({
        fields: [['plan.operations.0.holeDiameterMm', '2~10']],
        reason: 'OTHER',
        operationIndex: 1,
      }),
    ).toEqual(
      expect.objectContaining({
        code: 'PLAN_INVALID',
        details: { operationIndex: 1 },
      }),
    );
    expect(await failWith('not an object')).toEqual(
      expect.objectContaining({ code: 'PLAN_INVALID', details: {} }),
    );
  });

  it('로그인 없이는 401, 고객이 아닌 계정은 403', async () => {
    await request(context.app.getHttpServer())
      .post('/api/v1/model-jobs')
      .send(generate)
      .expect(401);
    const operator = await registerAndLogin(context, 'OPERATOR');
    expect(code((await post(operator, generate).expect(403)).body)).toBe(
      'FORBIDDEN',
    );
  });
});
