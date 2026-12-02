import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { delimiter, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import * as s from '../src/db/schema';
import { ANALYZER_VERSION } from '../src/files/analysis-request';
import { ModelJobCpuPublisher } from '../src/model-jobs/model-job-cpu-publisher';
import { ModelJobWatcher } from '../src/model-jobs/model-job-watcher';
import { modelJobResponseSchema } from '../src/model-jobs/model-jobs.schema';
import { MODEL_JOB_PUBSUB, PubSub, PubSubError } from '../src/pubsub/pubsub';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { fakeWorkerS3 } from './support/fake-worker-s3';
import { NL3D_HOLE } from './support/nl3d.fixture';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

class CpuQueue extends PubSub {
  readonly configured = true;
  calls: unknown[][] = [];
  failure: Error | undefined;
  gate: Promise<void> | undefined;
  async publish(messages: readonly unknown[]): Promise<void> {
    this.calls.push([...messages]);
    await this.gate;
    if (this.failure) throw this.failure;
  }
}

const python = process.env.WORKER_TEST_PYTHON;
const describeWorker =
  python && process.env.DATABASE_URL ? describe : describe.skip;

/** 스크립트가 있으면 그것을, nl3d_worker는 RSS 관찰 래퍼를, 나머지는 모듈을 한 번 실행한다 */
function workerArgs(
  module: string,
  script: string | undefined,
  observed: string,
) {
  if (script) return ['-c', script];
  if (module === 'nl3d_worker')
    return ['-c', observed, '--mode', 'local', '--once'];
  return ['-m', module, '--mode', 'local', '--once'];
}

describeWorker('212 CPU 발행·실제 Python 워커·고객 조회', () => {
  jest.setTimeout(120_000);
  let context: OrderAuthHarness;
  let s3: Awaited<ReturnType<typeof fakeWorkerS3>>;
  const storage = new FakeObjectStorage();
  const queue = new CpuQueue();
  let publisher: ModelJobCpuPublisher;

  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder
        .overrideProvider(ObjectStorage)
        .useValue(storage)
        .overrideProvider(MODEL_JOB_PUBSUB)
        .useValue(queue),
    );
    publisher = context.app.get(ModelJobCpuPublisher);
    s3 = await fakeWorkerS3(storage);
  });
  afterAll(async () => {
    await s3?.close();
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.modelJobs);
    await context.db.delete(s.outboxEvents);
    await context.db.delete(s.rateLimitCounters);
    queue.calls = [];
    queue.failure = undefined;
    queue.gate = undefined;
  });

  async function runWorker(module: string, script?: string): Promise<number> {
    // CLI·실행 경로는 그대로 두고 시험에서 RSS 숫자만 수집한다. 출력 원문은 로그로 보내지 않는다.
    const observed = `import nl3d_worker.__main__ as cli\nBase=cli.CpuWorker\nclass Observed(Base):\n def handle(self,message):\n  outcome=super().handle(message)\n  print('CPU_TEST_RSS='+str(self.metrics.get('peakRssBytes',0)))\n  return outcome\ncli.CpuWorker=Observed\nraise SystemExit(cli.main())`;
    return new Promise<number>((accept, reject) => {
      let peakRss = 0;
      let stdout = '';
      const args = workerArgs(module, script, observed);
      const child = spawn(python! /* NOSONAR 빼면 tsc 오류 */, args, {
        cwd: resolve(__dirname, '../worker'),
        env: {
          ...process.env,
          NODE_ENV: 'development',
          PYTHONPATH: [
            resolve(__dirname, '../worker'),
            resolve(__dirname, '../../AI/nl3d_cpu'),
            resolve(__dirname, '../../AI/mesh_measurement'),
          ].join(delimiter),
          STORAGE_ENDPOINT: s3.endpoint,
          STORAGE_BUCKET: 'test',
          STORAGE_ACCESS_KEY: 'test',
          STORAGE_SECRET_KEY: 'test',
          WORKER_ANALYZER: 'analysis_worker.mesh_analyzer:analyze',
          WORKER_ANALYZER_VERSION: ANALYZER_VERSION,
        },
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 100_000,
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.length > 65_536) {
          child.kill();
          return;
        }
        for (const line of stdout.split('\n').slice(0, -1)) {
          if (line.startsWith('CPU_TEST_RSS=')) {
            const value = Number(line.slice('CPU_TEST_RSS='.length));
            if (Number.isSafeInteger(value) && value > 0)
              peakRss = Math.max(peakRss, value);
          }
        }
        stdout = stdout.slice(stdout.lastIndexOf('\n') + 1);
      });
      child.on('error', () => reject(new Error('CPU 시험 프로세스 실행 실패')));
      child.on('close', (code) =>
        code === 0
          ? accept(peakRss)
          : reject(new Error('CPU 시험 프로세스 종료 실패')),
      );
    });
  }

  async function fixture() {
    const owner = await registerAndLogin(context);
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
        uploadKey: `uploads/${id}`,
        storageKey: `files/${id}`,
        sizeBytes: 684,
      })
      .returning();
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/model-jobs')
      .set('Authorization', owner.authorization)
      .send({ plan: NL3D_HOLE, sourceFileId: file!.publicId })
      .expect(202);
    return {
      owner,
      file: file!,
      job: modelJobResponseSchema.parse(response.body),
    };
  }

  it('CPU 이벤트만 발행하고 종료 작업·분석 이벤트는 제외한다', async () => {
    const f = await fixture();
    await context.db.insert(s.outboxEvents).values({
      id: randomUUID(),
      eventType: 'ANALYSIS_REQUESTED',
      aggregateId: f.file.id,
      payload: { analysis: true },
    });
    expect(await publisher.runOnce()).toBe(1);
    expect(queue.calls).toEqual([[{ jobPublicId: f.job.jobId }]]);
    const [event] = await context.db
      .select()
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.eventType, 'MODEL_JOB_CPU_REQUESTED'));
    expect(event?.status).toBe('PUBLISHED');
    await context.db.update(s.modelJobs).set({ status: 'SUCCEEDED' });
    await context.db.update(s.outboxEvents).set({ status: 'PENDING' });
    expect(await publisher.runOnce()).toBe(0);
  });

  it('발행 실패 5·30·60초 백오프와 동시 발행 점유를 지킨다', async () => {
    await fixture();
    queue.failure = new PubSubError('PUBSUB_UNAVAILABLE');
    for (const seconds of [5, 30, 60]) {
      const before = Date.now();
      expect(await publisher.runOnce()).toBe(0);
      const [event] = await context.db.select().from(s.outboxEvents);
      expect(event!.availableAt.getTime() - before).toBeGreaterThan(
        seconds * 1000 - 1000,
      );
      expect(event!.lastError).toBe('PUBSUB_UNAVAILABLE');
      await context.db.update(s.outboxEvents).set({ availableAt: new Date(0) });
    }
    queue.failure = undefined;
    const results = await Promise.all([
      publisher.runOnce(),
      publisher.runOnce(),
    ]);
    expect(results.sort()).toEqual([0, 1]);
  });

  it('발행 중 감시기가 재대기시켜도 교착 없이 새 outbox를 보존한다', async () => {
    await fixture();
    await context.db.update(s.modelJobs).set({
      status: 'CPU_RUNNING',
      attemptId: randomUUID(),
      attempts: 1,
      leaseUntil: new Date(Date.now() - 60_000),
    });
    let release!: () => void;
    queue.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publishing = publisher.runOnce();
    try {
      for (let i = 0; i < 100 && queue.calls.length === 0; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(queue.calls).toHaveLength(1);
      await context.app.get(ModelJobWatcher).runOnce();
    } finally {
      release();
    }
    await publishing;
    const [event] = await context.db.select().from(s.outboxEvents);
    expect(event!.status).toBe('PENDING');
    const [job] = await context.db.select().from(s.modelJobs);
    expect(job!.status).toBe('WAITING_CPU');
  });

  it.each([false, true])(
    'STL 업로드·분석 → 작업 API → CPU --once → 고객 결과 (외부 구멍=%s)',
    async (outside) => {
      const started = performance.now();
      const owner = await registerAndLogin(context);
      // 실제 STL을 Python으로 만들고, 서명 검증 없는 로컬 S3 시험 대역에 올린다.
      await runWorker(
        '',
        `import os, boto3, trimesh\ns=boto3.client('s3',endpoint_url=os.environ['STORAGE_ENDPOINT'],aws_access_key_id='test',aws_secret_access_key='test')\ns.put_object(Bucket='test',Key='uploads/cube',Body=trimesh.creation.box(extents=(20,20,10)).export(file_type='stl'),ContentType='model/stl')`,
      );
      const bytes = storage.objects.get('uploads/cube')!.bytes!;
      const uploaded = await request(context.app.getHttpServer())
        .post('/api/v1/files/upload-url')
        .set('Authorization', owner.authorization)
        .send({
          fileName: 'cube.stl',
          sizeBytes: bytes.length,
          kind: 'MODEL',
          unit: 'MM',
        })
        .expect(201);
      const fileId = (uploaded.body as { fileId: string }).fileId;
      const [file] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.publicId, fileId));
      storage.put(file!.uploadKey, bytes.length, 'model/stl', bytes);
      await request(context.app.getHttpServer())
        .post(`/api/v1/files/${fileId}/complete`)
        .set('Authorization', owner.authorization)
        .expect(200);
      await runWorker('analysis_worker');
      const analysis = await request(context.app.getHttpServer())
        .get(`/api/v1/files/${fileId}/analysis`)
        .set('Authorization', owner.authorization)
        .expect(200);
      expect((analysis.body as { status: string }).status).toBe('SUCCEEDED');
      const plan = {
        generative: null,
        operations: [
          {
            op: 'HOLE',
            face: 'TOP',
            diameterMm: 5,
            through: true,
            ...(outside ? { offsetMm: { u: 1000 } } : {}),
          },
        ],
      };
      const accepted = await request(context.app.getHttpServer())
        .post('/api/v1/model-jobs')
        .set('Authorization', owner.authorization)
        .send({ plan, sourceFileId: fileId })
        .expect(202);
      const jobId = modelJobResponseSchema.parse(accepted.body).jobId;
      const peakRssBytes = await runWorker('nl3d_worker');
      const response = await request(context.app.getHttpServer())
        .get(`/api/v1/model-jobs/${jobId}`)
        .set('Authorization', owner.authorization)
        .expect(200);
      const job = modelJobResponseSchema.parse(response.body);
      expect(job.status).toBe(outside ? 'FAILED' : 'SUCCEEDED');
      const [stored] = await context.db
        .select()
        .from(s.modelJobs)
        .where(eq(s.modelJobs.publicId, jobId));
      expect(stored!.stage).toBeNull();
      expect(stored!.attemptId).toBeNull();
      expect(stored!.leaseUntil).toBeNull();
      expect(stored!.finishedAt).not.toBeNull();
      if (outside) {
        expect(job.failure).toMatchObject({
          code: 'OPERATION_FAILED',
          details: { operationIndex: 0 },
        });
        expect(Object.keys(job.failure!.details)).toEqual(['operationIndex']);
      } else {
        expect(job.result?.files.map((file) => file.name)).toEqual([
          'result.stl',
          'preview.glb',
        ]);
        const files = stored!.result!.files as { key: string }[];
        for (const file of files)
          expect(storage.objects.get(file.key)?.bytes?.length).toBeGreaterThan(
            0,
          );
        expect(JSON.stringify(job.result)).not.toContain('model-jobs/');

        // 178: 다 만든 결과를 원본으로 한 번 더 고친다(sourceJobId). CPU 워커가 그 result.stl(mm)을 받는다
        const again = await request(context.app.getHttpServer())
          .post('/api/v1/model-jobs')
          .set('Authorization', owner.authorization)
          .send({
            plan: {
              generative: null,
              operations: [
                { op: 'HOLE', face: 'FRONT', diameterMm: 3, through: true },
              ],
            },
            sourceJobId: jobId,
          })
          .expect(202);
        const againId = modelJobResponseSchema.parse(again.body).jobId;
        await runWorker('nl3d_worker');
        const chained = modelJobResponseSchema.parse(
          (
            await request(context.app.getHttpServer())
              .get(`/api/v1/model-jobs/${againId}`)
              .set('Authorization', owner.authorization)
              .expect(200)
          ).body,
        );
        expect(chained).toMatchObject({
          status: 'SUCCEEDED',
          sourceJobId: jobId,
          sourceFileId: null,
        });
      }
      const [event] = await context.db
        .select()
        .from(s.outboxEvents)
        .where(eq(s.outboxEvents.aggregateId, stored!.id));
      expect(event!.status).toBe('PENDING'); // 로컬 모드는 발행 상태를 바꾸지 않는다.
      expect(peakRssBytes).toBeGreaterThan(0);
      console.log(
        'CPU212_E2E',
        JSON.stringify({
          outside,
          status: job.status,
          elapsedMs: Math.round(performance.now() - started),
          peakRssBytes,
        }),
      );
    },
  );
});
