import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../src/db/schema';
import {
  gpuClaimResponseSchema,
  gpuHeartbeatResponseSchema,
  gpuJobStatusResponseSchema,
  gpuTransferUrlsResponseSchema,
} from '../src/model-jobs/gpu-jobs.schema';
import {
  GPU_LEASE_SECONDS,
  gpuOutputKey,
} from '../src/model-jobs/gpu-jobs.service';
import {
  LEASE_GRACE_SECONDS,
  ModelJobWatcher,
} from '../src/model-jobs/model-job-watcher';
import { modelJobResponseSchema } from '../src/model-jobs/model-jobs.schema';
import {
  MODEL_JOB_CPU_REQUESTED,
  MODEL_JOB_GPU_QUEUE_LIMIT,
} from '../src/model-jobs/model-jobs.service';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { interpreted } from './support/nl3d.fixture';
import {
  createOrderAuthHarness,
  createServiceClient,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * 174 2차: GPU 워커 내부 API·감시기·고객 SSE (docs/ai/213-nl3d-contract.md 6.1·6.3·8.1, docs/api.md 14장).
 * 실제 인증·일회용 PostgreSQL. 저장소는 메모리 가짜, 워커는 HTTP 호출로 흉내 낸다
 */
/** 점유 기한 + 여유(15초)를 넘긴 시각 */
const EXPIRED_MS = (LEASE_GRACE_SECONDS + 5) * 1000;
let context: OrderAuthHarness;
const storage = new FakeObjectStorage();
let worker: string;
let base: string;

const DRAGON = {
  generative: {
    mode: 'GENERATE',
    promptEn: 'A cute baby dragon figurine sitting.',
  },
  operations: [],
};
const WINGS = {
  generative: {
    mode: 'SHAPE_EDIT',
    promptEn: 'Spread only the wings wide open.',
  },
  operations: [],
};

const api = () => request(context.app.getHttpServer());
const gpu = (path: string, body: object = {}, authorization = worker) =>
  api()
    .post(`/api/v1/internal/gpu/jobs/${path}`)
    .set('Authorization', authorization)
    .send(body);
const status = (body: unknown) => gpuJobStatusResponseSchema.parse(body).status;
const code = (body: unknown) =>
  (body as { error: { code: string } }).error.code;

async function generateJob(customer?: OrderLogin) {
  const owner = customer ?? (await registerAndLogin(context));
  const res = await api()
    .post('/api/v1/model-jobs')
    .set('Authorization', owner.authorization)
    .send(
      interpreted(context.app, owner.user.id, {
        plan: DRAGON,
        output: { maxDimensionMm: 40 },
      }),
    )
    .expect(202);
  return { owner, job: modelJobResponseSchema.parse(res.body) };
}

async function shapeEditJob(unit: 'MM' | 'INCH' = 'MM') {
  const owner = await registerAndLogin(context);
  const id = randomUUID();
  await context.db.insert(s.uploadedFiles).values({
    id,
    publicId: `fil_${id.slice(0, 18)}`,
    ownerId: owner.user.id,
    kind: 'MODEL',
    format: 'STL',
    unit,
    status: 'UPLOADED',
    originalName: 'dragon.stl',
    uploadKey: `uploads/${id}`,
    storageKey: `files/${id}`,
  });
  const res = await api()
    .post('/api/v1/model-jobs')
    .set('Authorization', owner.authorization)
    .send(
      interpreted(context.app, owner.user.id, {
        plan: WINGS,
        sourceFileId: `fil_${id.slice(0, 18)}`,
      }),
    )
    .expect(202);
  return {
    owner,
    job: modelJobResponseSchema.parse(res.body),
    storageKey: `files/${id}`,
  };
}

async function claim(loaded: 'TRELLIS' | 'ALCHEMY' | null = null) {
  const res = await gpu('claim', { workerId: 'l40s-1', loaded }).expect(200);
  return gpuClaimResponseSchema.parse(res.body);
}

async function hourlyCount(customerId: string) {
  const [counter] = await context.db
    .select()
    .from(s.rateLimitCounters)
    .where(eq(s.rateLimitCounters.counterKey, `model-job:${customerId}`));
  return counter?.count;
}

async function row(jobId: string) {
  const [job] = await context.db
    .select()
    .from(s.modelJobs)
    .where(eq(s.modelJobs.publicId, jobId));
  if (!job) throw new Error('작업 행 없음');
  return job;
}

/** 워커가 결과 두 개를 올린 것처럼 */
function uploaded(jobId: string, attemptId: string) {
  storage.put(gpuOutputKey(jobId, attemptId, 'baked.glb'), 4_000_000, null);
  storage.put(gpuOutputKey(jobId, attemptId, 'concept.png'), 800_000, null);
}

/** 대기 중인 다른 작업이 남지 않게 끝낸다 (claim은 가장 오래된 작업부터 준다) */
async function clearQueue() {
  await context.db
    .update(s.modelJobs)
    .set({ status: 'CANCELED', finishedAt: new Date() })
    .where(
      sql`${s.modelJobs.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`,
    );
}

describe('자연어 3D GPU 워커 내부 API (e2e)', () => {
  it.each(['MM', 'INCH'] as const)(
    'claim이 원본 %s 단위를 보존한다',
    async (unit) => {
      await shapeEditJob(unit);
      expect((await claim()).source).toEqual({ format: 'STL', unit });
    },
  );
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    worker = (await createServiceClient(context, ['GPU_WORKER'])).authorization;
    await context.app.listen(0, '127.0.0.1');
    const { port } = (
      context.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    base = `http://127.0.0.1:${port}/api/v1`;
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    storage.reset();
    await clearQueue();
    await context.db.delete(s.rateLimitCounters);
  });

  it('GPU_WORKER 범위 서비스 토큰만 통과한다', async () => {
    const customer = await registerAndLogin(context);
    const mes = await createServiceClient(context, ['PRODUCTION_READ']);
    await gpu('claim', { workerId: 'x' }, '').expect(401);
    await gpu('claim', { workerId: 'x' }, customer.authorization).expect(401);
    await gpu('claim', { workerId: 'x' }, mes.authorization).expect(403);
    await gpu('claim', { workerId: 'x' }).expect(204);
  });

  it('점유하면 GPU 작업 중이 되고 새 attemptId를 받으며, 같은 작업을 두 번 주지 않는다', async () => {
    const { owner, job } = await generateJob();
    const claimed = await claim();
    expect(claimed).toMatchObject({
      jobId: job.jobId,
      kind: 'GENERATE',
      leaseSeconds: GPU_LEASE_SECONDS,
      generative: DRAGON.generative,
      source: null,
    });
    const stored = await row(job.jobId);
    expect(stored).toMatchObject({
      status: 'GPU_RUNNING',
      attemptId: claimed.attemptId,
      attempts: 1,
    });
    expect(stored.leaseUntil!.getTime()).toBeGreaterThan(Date.now());
    await gpu('claim', { workerId: 'l40s-1' }).expect(204);
    // 고객에게는 attemptId 같은 내부 값이 보이지 않는다
    const view = await api()
      .get(`/api/v1/model-jobs/${job.jobId}`)
      .set('Authorization', owner.authorization)
      .expect(200);
    expect(view.body).toMatchObject({ status: 'GPU_RUNNING' });
    expect(JSON.stringify(view.body)).not.toContain(claimed.attemptId);
  });

  it('조회: 대기 중이면 앞에서 GPU를 쓸 작업 수, 점유하면 처음 점유한 시각을 준다', async () => {
    const first = await generateJob();
    const second = await generateJob();
    const third = await generateJob();
    const view = async ({
      owner,
      job,
    }: Awaited<ReturnType<typeof generateJob>>) =>
      (
        await api()
          .get(`/api/v1/model-jobs/${job.jobId}`)
          .set('Authorization', owner.authorization)
          .expect(200)
      ).body as { queueAhead: number | null; startedAt: string | null };
    expect(first.job).toMatchObject({ queueAhead: 0, startedAt: null });
    expect(third.job).toMatchObject({ queueAhead: 2, startedAt: null });

    const claimed = await claim();
    expect(claimed.jobId).toBe(first.job.jobId);
    const running = await view(first);
    expect(running.queueAhead).toBeNull();
    expect(running.startedAt).not.toBeNull();
    // 실행 중 1건 + 먼저 접수된 대기 작업
    expect((await view(second)).queueAhead).toBe(1);
    expect((await view(third)).queueAhead).toBe(2);

    // 일시 실패로 대기열에 돌아갔다가 다시 점유해도 처음 점유한 시각은 그대로다
    await gpu(`${first.job.jobId}/fail`, {
      attemptId: claimed.attemptId,
      code: 'CUDA_ERROR',
      message: 'CUDA error',
      transient: true,
    }).expect(200);
    expect(await view(first)).toMatchObject({
      queueAhead: 0,
      startedAt: running.startedAt,
    });
    expect((await claim()).jobId).toBe(first.job.jobId);
    expect((await view(first)).startedAt).toBe(running.startedAt);

    // 마감이 지나 워커가 집지 않는 대기 작업은 세지 않는다
    await context.db
      .update(s.modelJobs)
      .set({ jobDeadlineAt: new Date(Date.now() - 1_000) })
      .where(eq(s.modelJobs.publicId, second.job.jobId));
    expect((await view(third)).queueAhead).toBe(1);
  });

  it('올라온 모델과 같은 종류를 먼저 주되, 60초 넘게 기다린 다른 종류가 있으면 그것부터', async () => {
    await generateJob();
    const edit = await shapeEditJob();
    expect((await claim('ALCHEMY')).jobId).toBe(edit.job.jobId);
    await clearQueue();

    const older = await generateJob();
    const newer = await shapeEditJob();
    await context.db
      .update(s.modelJobs)
      .set({ createdAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(s.modelJobs.publicId, older.job.jobId));
    expect((await claim('ALCHEMY')).jobId).toBe(older.job.jobId);
    expect((await claim('ALCHEMY')).jobId).toBe(newer.job.jobId);
  });

  it('서명 URL: 생성은 결과 PUT만, 형태 편집은 원본 GET까지. 키에 attemptId가 들어간다', async () => {
    await generateJob();
    const first = await claim();
    const urls = await gpu(`${first.jobId}/transfer-urls`, {
      attemptId: first.attemptId,
      upload: [
        { name: 'baked.glb', sizeBytes: 4_000_000 },
        { name: 'concept.png', sizeBytes: 800_000 },
      ],
    }).expect(200);
    const transfer = gpuTransferUrlsResponseSchema.parse(urls.body);
    expect(transfer.sourceGetUrl).toBeNull();
    expect(transfer.uploads).toHaveLength(2);
    expect(storage.calls.filter((c) => c.op === 'presignPut')).toEqual([
      {
        op: 'presignPut',
        key: gpuOutputKey(first.jobId, first.attemptId, 'baked.glb'),
      },
      {
        op: 'presignPut',
        key: gpuOutputKey(first.jobId, first.attemptId, 'concept.png'),
      },
    ]);
    const tooBig = await gpu(`${first.jobId}/transfer-urls`, {
      attemptId: first.attemptId,
      upload: [{ name: 'baked.glb', sizeBytes: 200 * 1024 ** 2 }],
    }).expect(400);
    expect(tooBig.body).toMatchObject({
      error: { details: { fields: [{ path: 'upload.0.sizeBytes' }] } },
    });
    const twice = await gpu(`${first.jobId}/transfer-urls`, {
      attemptId: first.attemptId,
      upload: [
        { name: 'concept.png', sizeBytes: 1 },
        { name: 'concept.png', sizeBytes: 1 },
      ],
    }).expect(400);
    expect(twice.body).toMatchObject({
      error: { details: { fields: [{ path: 'upload.1.name' }] } },
    });

    await clearQueue();
    const edit = await shapeEditJob();
    const second = await claim();
    expect(second.source).toEqual({ format: 'STL', unit: 'MM' });
    const sourceUrls = await gpu(`${second.jobId}/transfer-urls`, {
      attemptId: second.attemptId,
    }).expect(200);
    expect(
      gpuTransferUrlsResponseSchema.parse(sourceUrls.body).sourceGetUrl,
    ).toContain(edit.storageKey);
    const stale = await gpu(`${second.jobId}/transfer-urls`, {
      attemptId: randomUUID(),
    }).expect(409);
    expect(code(stale.body)).toBe('ATTEMPT_STALE');
  });

  it('하트비트: 기한을 늘리고 단계를 기록한다. 취소되면 canceled, 다른 attemptId는 409', async () => {
    const { owner, job } = await generateJob();
    const claimed = await claim();
    await context.db
      .update(s.modelJobs)
      .set({ leaseUntil: new Date(Date.now() + 5_000) })
      .where(eq(s.modelJobs.publicId, job.jobId));
    const beat = await gpu(`${job.jobId}/heartbeat`, {
      attemptId: claimed.attemptId,
      stage: 'BUILDING_3D',
    }).expect(200);
    const extended = gpuHeartbeatResponseSchema.parse(beat.body);
    expect(extended.canceled).toBe(false);
    expect(
      new Date(extended.leaseUntil! /* NOSONAR 빼면 tsc 오류 */).getTime(),
    ).toBeGreaterThan(Date.now() + 60_000);
    expect((await row(job.jobId)).stage).toBe('BUILDING_3D');
    expect(
      code(
        (await gpu(`${job.jobId}/heartbeat`, { attemptId: randomUUID() })).body,
      ),
    ).toBe('ATTEMPT_STALE');

    await api()
      .post(`/api/v1/model-jobs/${job.jobId}/cancel`)
      .set('Authorization', owner.authorization)
      .expect(200);
    const canceled = await gpu(`${job.jobId}/heartbeat`, {
      attemptId: claimed.attemptId,
    }).expect(200);
    expect(canceled.body).toEqual({ leaseUntil: null, canceled: true });
  });

  it('완료: 두 파일이 있어야 CPU 대기로 넘기고 outbox를 쌓는다. 같은 attemptId 재전송은 한 번만 반영', async () => {
    const { job } = await generateJob();
    const claimed = await claim();
    const body = {
      attemptId: claimed.attemptId,
      seed: claimed.seed,
      timingSeconds: { BUILDING_3D: 19.4, BAKING: 23.9 },
    };
    const missing = await gpu(`${job.jobId}/complete`, body).expect(409);
    expect(code(missing.body)).toBe('GPU_OUTPUT_MISSING');

    uploaded(job.jobId, claimed.attemptId);
    const done = await gpu(`${job.jobId}/complete`, body).expect(200);
    expect(done.body).toEqual({ jobId: job.jobId, status: 'WAITING_CPU' });
    const again = await gpu(`${job.jobId}/complete`, body).expect(200);
    expect(again.body).toEqual(done.body);

    const stored = await row(job.jobId);
    expect(stored).toMatchObject({
      status: 'WAITING_CPU',
      attemptId: null,
      attempts: 0,
      leaseUntil: null,
    });
    expect(stored.gpuOutput).toMatchObject({
      attemptId: claimed.attemptId,
      seed: claimed.seed,
      files: {
        'baked.glb': {
          key: gpuOutputKey(job.jobId, claimed.attemptId, 'baked.glb'),
          sizeBytes: 4_000_000,
        },
      },
    });
    const events = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, stored.id));
    expect(events.map((e) => [e.eventType, e.payload])).toEqual([
      [MODEL_JOB_CPU_REQUESTED, { jobPublicId: job.jobId }],
    ]);
  });

  it('형태 편집 완료에는 원본 배율(mmPerUnit)이 있어야 한다', async () => {
    const { job } = await shapeEditJob();
    const claimed = await claim();
    uploaded(job.jobId, claimed.attemptId);
    const body = { attemptId: claimed.attemptId, seed: 42 };
    await gpu(`${job.jobId}/complete`, body).expect(400);
    await gpu(`${job.jobId}/complete`, { ...body, mmPerUnit: 50.006 }).expect(
      200,
    );
    expect((await row(job.jobId)).gpuOutput).toMatchObject({
      mmPerUnit: 50.006,
    });
  });

  it('실패: 일시적이면 3번째 시도까지 다시 대기열로, 그 뒤나 원본 오류는 실패로 끝난다', async () => {
    const { owner, job } = await generateJob();
    for (const attempt of [1, 2]) {
      const claimed = await claim();
      const body = {
        attemptId: claimed.attemptId,
        code: 'CUDA_ERROR',
        message: `CUDA error ${attempt}`,
        transient: true,
      };
      const res = await gpu(`${job.jobId}/fail`, body).expect(200);
      expect(status(res.body)).toBe('WAITING_GPU');
      // 되돌린 뒤에는 점유가 풀려 재전송이 409다 (워커는 버리면 되고, 서버는 이미 대기열)
      const again = await gpu(`${job.jobId}/fail`, body).expect(409);
      expect(again.body).toMatchObject({
        error: { code: 'ATTEMPT_STALE', details: { status: 'WAITING_GPU' } },
      });
    }
    const last = await claim();
    const failBody = {
      attemptId: last.attemptId,
      code: 'OUT_OF_MEMORY',
      message: 'CUDA out of memory',
      transient: true,
    };
    expect(
      status((await gpu(`${job.jobId}/fail`, failBody).expect(200)).body),
    ).toBe('FAILED');
    expect(
      status((await gpu(`${job.jobId}/fail`, failBody).expect(200)).body),
    ).toBe('FAILED');
    const view = await api()
      .get(`/api/v1/model-jobs/${job.jobId}`)
      .set('Authorization', owner.authorization)
      .expect(200);
    // 워커 원문(CUDA out of memory)과 attemptId는 고객에게 보이지 않는다
    expect((view.body as { failure: unknown }).failure).toEqual({
      code: 'GENERATION_FAILED',
      message: '3D 모델을 만들지 못했어요. 문장을 바꾸거나 다시 시도해 주세요.',
      retryable: true,
      details: {},
    });

    const edit = await shapeEditJob();
    const claimed = await claim();
    await gpu(`${edit.job.jobId}/fail`, {
      attemptId: claimed.attemptId,
      code: 'SOURCE_UNREADABLE',
      message: 'trimesh: no faces',
      transient: true,
    }).expect(200);
    expect((await row(edit.job.jobId)).failure).toMatchObject({
      code: 'SOURCE_UNREADABLE',
      retryable: false,
    });
  });

  it('감시기: 점유 기한이 지나면 다시 대기열로 돌리고, 늦게 온 옛 실행의 완료는 거절한다', async () => {
    const watcher = context.app.get(ModelJobWatcher);
    const { job } = await generateJob();
    const old = await claim();
    await context.db
      .update(s.modelJobs)
      .set({ leaseUntil: new Date(Date.now() - EXPIRED_MS) })
      .where(eq(s.modelJobs.publicId, job.jobId));
    expect(await watcher.runOnce()).toEqual({ failed: 0, requeued: 1 });
    expect((await row(job.jobId)).status).toBe('WAITING_GPU');

    const fresh = await claim();
    expect(fresh.attemptId).not.toBe(old.attemptId);
    uploaded(job.jobId, old.attemptId);
    const late = await gpu(`${job.jobId}/complete`, {
      attemptId: old.attemptId,
      seed: old.seed,
    }).expect(409);
    expect(code(late.body)).toBe('ATTEMPT_STALE');
    expect(await row(job.jobId)).toMatchObject({
      status: 'GPU_RUNNING',
      attemptId: fresh.attemptId,
      attempts: 2,
    });
  });

  it('감시기: 시도를 다 쓰면 WORKER_LOST, 접수 후 30분이 지나면 TIMEOUT, CPU 점유 만료는 outbox 재발행', async () => {
    const watcher = context.app.get(ModelJobWatcher);
    const lost = await generateJob();
    await claim();
    await context.db
      .update(s.modelJobs)
      .set({ attempts: 3, leaseUntil: new Date(Date.now() - EXPIRED_MS) })
      .where(eq(s.modelJobs.publicId, lost.job.jobId));
    const late = await generateJob();
    await context.db
      .update(s.modelJobs)
      .set({ jobDeadlineAt: new Date(Date.now() - 1_000) })
      .where(eq(s.modelJobs.publicId, late.job.jobId));
    expect(await watcher.runOnce()).toEqual({ failed: 2, requeued: 0 });
    expect((await row(lost.job.jobId)).failure).toMatchObject({
      code: 'WORKER_LOST',
    });
    // GPU를 쓰기 전에 마감이 지났으면 대기열 탓이라고 알린다
    expect((await row(late.job.jobId)).failure).toMatchObject({
      code: 'TIMEOUT',
      message:
        '대기 중인 작업이 많아 시간 안에 시작하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
    });
    // 화면은 코드별 문구를 쓰므로 대기열 경우를 상세로 받는다
    const failureOf = async ({ owner, job }: typeof late) =>
      (
        (
          await api()
            .get(`/api/v1/model-jobs/${job.jobId}`)
            .set('Authorization', owner.authorization)
            .expect(200)
        ).body as { failure: unknown }
      ).failure;
    expect(await failureOf(late)).toMatchObject({
      code: 'TIMEOUT',
      details: { reason: 'QUEUE' },
    });
    expect(await failureOf(lost)).toMatchObject({
      code: 'WORKER_LOST',
      details: {},
    });

    const cpu = await generateJob();
    const claimed = await claim();
    uploaded(cpu.job.jobId, claimed.attemptId);
    await gpu(`${cpu.job.jobId}/complete`, {
      attemptId: claimed.attemptId,
      seed: 1,
    }).expect(200);
    const stored = await row(cpu.job.jobId);
    await context.db
      .update(s.outboxEvents)
      .set({ status: 'PUBLISHED', publishedAt: new Date() })
      .where(eq(s.outboxEvents.aggregateId, stored.id));
    // CPU 단계 워커(212 2차)가 점유했다가 끊긴 것처럼
    await context.db
      .update(s.modelJobs)
      .set({
        status: 'CPU_RUNNING',
        attemptId: randomUUID(),
        attempts: 1,
        leaseUntil: new Date(Date.now() - EXPIRED_MS),
      })
      .where(eq(s.modelJobs.id, stored.id));
    expect(await watcher.runOnce()).toEqual({ failed: 0, requeued: 1 });
    expect((await row(cpu.job.jobId)).status).toBe('WAITING_CPU');
    const [event] = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, stored.id));
    expect(event?.status).toBe('PENDING');
  });

  it('감시기: 점유 기한이 막 지난 작업은 여유 15초 동안 되돌리지 않는다', async () => {
    const watcher = context.app.get(ModelJobWatcher);
    const { job } = await generateJob();
    const claimed = await claim();
    await context.db
      .update(s.modelJobs)
      .set({ leaseUntil: new Date(Date.now() - 5_000) })
      .where(eq(s.modelJobs.publicId, job.jobId));
    expect(await watcher.runOnce()).toEqual({ failed: 0, requeued: 0 });
    // 그 사이 하트비트가 오면 그대로 이어진다
    await gpu(`${job.jobId}/heartbeat`, {
      attemptId: claimed.attemptId,
    }).expect(200);
    expect((await row(job.jobId)).status).toBe('GPU_RUNNING');
  });

  it('GPU 대기열이 상한(10건)에 닿으면 생성·형태 편집 접수를 429 QUEUE_FULL로 거절한다', async () => {
    for (let i = 0; i < MODEL_JOB_GPU_QUEUE_LIMIT; i++) {
      await generateJob();
      await context.db.delete(s.rateLimitCounters); // 가입 호출 제한에 걸리지 않게
    }
    const customer = await registerAndLogin(context);
    const full = await api()
      .post('/api/v1/model-jobs')
      .set('Authorization', customer.authorization)
      .send(
        interpreted(context.app, customer.user.id, {
          plan: DRAGON,
          output: { maxDimensionMm: 40 },
        }),
      )
      .expect(429);
    expect(full.body).toMatchObject({
      error: { code: 'RATE_LIMITED', details: { reason: 'QUEUE_FULL' } },
    });
    // 거절된 접수는 시간당 한도를 쓰지 않는다
    expect(await hourlyCount(customer.user.id)).toBeUndefined();
    // GPU를 쓰지 않는 정밀 편집은 받는다
    const id = randomUUID();
    await context.db.insert(s.uploadedFiles).values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: customer.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'part.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
    });
    await api()
      .post('/api/v1/model-jobs')
      .set('Authorization', customer.authorization)
      .send({
        plan: {
          generative: null,
          operations: [{ op: 'RESIZE', axis: 'LONGEST', targetMm: 30 }],
        },
        sourceFileId: `fil_${id.slice(0, 18)}`,
      })
      .expect(202);
    expect(await hourlyCount(customer.user.id)).toBe(1);
    // 고객 10명 가입·접수로 6초 안팎 걸려 Jest 기본 5초를 넘을 수 있다
  }, 30_000);

  it('같은 Idempotency-Key 재요청은 한도(시간당 10건)를 넘겨 보내도 처음 응답이고 한 번만 센다', async () => {
    const owner = await registerAndLogin(context);
    const first = await api()
      .post('/api/v1/model-jobs')
      .set('Authorization', owner.authorization)
      .set('Idempotency-Key', 'mjb-retry-1')
      .send(
        interpreted(context.app, owner.user.id, {
          plan: DRAGON,
          output: { maxDimensionMm: 40 },
        }),
      )
      .expect(202);
    for (let i = 0; i < 10; i++) {
      const again = await api()
        .post('/api/v1/model-jobs')
        .set('Authorization', owner.authorization)
        .set('Idempotency-Key', 'mjb-retry-1')
        .send(
          interpreted(context.app, owner.user.id, {
            plan: DRAGON,
            output: { maxDimensionMm: 40 },
          }),
        )
        .expect(202);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(modelJobResponseSchema.parse(again.body).jobId).toBe(
        modelJobResponseSchema.parse(first.body).jobId,
      );
    }
    expect(await hourlyCount(owner.user.id)).toBe(1);
  });

  it('고객: 진행 중 작업 조회와 변경 신호 SSE (ping은 이벤트로 온다)', async () => {
    const customer = await registerAndLogin(context);
    await api()
      .get('/api/v1/model-jobs/active')
      .set('Authorization', customer.authorization)
      .expect(204);
    const { job } = await generateJob(customer);
    const active = await api()
      .get('/api/v1/model-jobs/active')
      .set('Authorization', customer.authorization)
      .expect(200);
    expect(modelJobResponseSchema.parse(active.body).jobId).toBe(job.jobId);

    const controller = new AbortController();
    const res = await fetch(`${base}/model-jobs/${job.jobId}/events`, {
      headers: { Authorization: customer.authorization },
      signal: controller.signal,
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const until = Date.now() + 5_000;
    try {
      await claim();
      while (!buffer.includes('MODEL_JOB_UPDATED') && Date.now() < until) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      controller.abort();
    }
    expect(buffer).toContain('data: {"type":"MODEL_JOB_UPDATED"}');

    const other = await registerAndLogin(context);
    await api()
      .get(`/api/v1/model-jobs/${job.jobId}/events`)
      .set('Authorization', other.authorization)
      .expect(404);
  });
});
