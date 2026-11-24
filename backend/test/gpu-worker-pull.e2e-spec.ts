import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import { delimiter, join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { issueServiceToken } from '../src/auth/service-clients';
import * as s from '../src/db/schema';
import { ANALYZER_VERSION } from '../src/files/analysis-request';
import { modelJobResponseSchema } from '../src/model-jobs/model-jobs.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import { fakeWorkerS3 } from './support/fake-worker-s3';
import { interpreted } from './support/nl3d.fixture';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/** 서명을 검증하지 않는 시험 URL. Python·Nest가 기존 S3 대역의 같은 바이트를 읽는다. */
class PullStorage extends FakeObjectStorage {
  endpoint = '';
  override presignGet(key: string): Promise<string> {
    return Promise.resolve(this.endpoint + '/test/' + key);
  }
  override presignPut(key: string): Promise<string> {
    return Promise.resolve(this.endpoint + '/test/' + key);
  }
}

const python = process.env.WORKER_TEST_PYTHON;
const describeWorker =
  python && process.env.DATABASE_URL ? describe : describe.skip;
describeWorker('173 GPU Pull → 212 CPU → 고객 결과 (모델만 대역)', () => {
  jest.setTimeout(240_000);
  let context: OrderAuthHarness;
  let s3: Awaited<ReturnType<typeof fakeWorkerS3>>;
  let root: string;
  let base: string;
  let workerToken: string;
  const storage = new PullStorage();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'nl3d173-'));
    s3 = await fakeWorkerS3(storage);
    storage.endpoint = s3.endpoint;
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    await context.app.listen(0, '127.0.0.1');
    const { port } = (
      context.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    base = `http://127.0.0.1:${port}/api/v1`;
    workerToken = (
      await issueServiceToken(context.db, '로컬 GPU 시험', ['GPU_WORKER'])
    ).token;
  });
  afterAll(async () => {
    await context?.close();
    await s3?.close();
    // mkdtemp로 직접 만든 시험 폴더만 지운다.
    if (root) await rm(root, { recursive: true, force: true });
  });

  function run(args: string[]): Promise<void> {
    return new Promise((accept, reject) => {
      const child = spawn(python! /* NOSONAR 빼면 tsc 오류 */, args, {
        cwd: resolve(__dirname, '../worker'),
        env: {
          ...process.env,
          NODE_ENV: 'development',
          PYTHONPATH: [
            resolve(__dirname, '../worker'),
            resolve(__dirname, '../../AI/nl3d_gpu'),
            resolve(__dirname, '../../AI/nl3d_cpu'),
            resolve(__dirname, '../../AI/mesh_measurement'),
          ].join(delimiter),
          NL3D_GPU_API_BASE_URL: base,
          NL3D_GPU_WORKER_TOKEN: workerToken,
          NL3D_GPU_WORKER_ID: 'local-test',
          NL3D_GPU_WORK_DIR: join(root, 'worker'),
          CUDA_VISIBLE_DEVICES: '1',
          NL3D_GPU_FLUX_DIR: root,
          NL3D_GPU_TRELLIS_DIR: root,
          NL3D_GPU_TRELLIS_SOURCE: root,
          NL3D_GPU_ALCHEMY_DIR: root,
          NL3D_GPU_ALCHEMY_SOURCE: root,
          NL3D_GPU_BIREFNET_DIR: root,
          NL3D_GPU_CUTOUT_PYTHON: python!,
          NL3D_GPU_BLENDER: root,
          STORAGE_ENDPOINT: s3.endpoint,
          STORAGE_BUCKET: 'test',
          STORAGE_ACCESS_KEY: 'test',
          STORAGE_SECRET_KEY: 'test',
          WORKER_ANALYZER: 'analysis_worker.mesh_analyzer:analyze',
          WORKER_ANALYZER_VERSION: ANALYZER_VERSION,
        },
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
        timeout: 180_000,
      });
      child.on('error', () =>
        reject(new Error('LOCAL_WORKER_TEST_START_FAILED')),
      );
      child.on('close', (code) =>
        code === 0
          ? accept()
          : reject(new Error('LOCAL_WORKER_TEST_EXIT_FAILED')),
      );
    });
  }

  it.each(['GENERATE', 'SHAPE_EDIT'] as const)(
    '%s가 실제 결과 파일과 SUCCEEDED까지 이어진다',
    async (kind) => {
      const began = performance.now();
      const owner = await registerAndLogin(context);
      let fileId: string | undefined;
      if (kind === 'SHAPE_EDIT') {
        // 인치 단위 STL을 실제 업로드하고 분석한다. 키·서명 URL은 출력하지 않는다.
        await run([
          '-c',
          `import os,boto3,trimesh\ns=boto3.client('s3',endpoint_url=os.environ['STORAGE_ENDPOINT'],aws_access_key_id='test',aws_secret_access_key='test')\ns.put_object(Bucket='test',Key='source-cube',Body=trimesh.creation.box(extents=(1,.5,.25)).export(file_type='stl'))`,
        ]);
        const bytes = storage.objects.get('source-cube')!.bytes!;
        const uploaded = await request(context.app.getHttpServer())
          .post('/api/v1/files/upload-url')
          .set('Authorization', owner.authorization)
          .send({
            fileName: 'source.stl',
            sizeBytes: bytes.length,
            kind: 'MODEL',
            unit: 'INCH',
          })
          .expect(201);
        fileId = (uploaded.body as { fileId: string }).fileId;
        const [file] = await context.db
          .select()
          .from(s.uploadedFiles)
          .where(eq(s.uploadedFiles.publicId, fileId));
        storage.put(file!.uploadKey, bytes.length, 'model/stl', bytes);
        await request(context.app.getHttpServer())
          .post(`/api/v1/files/${fileId}/complete`)
          .set('Authorization', owner.authorization)
          .expect(200);
        await run(['-m', 'analysis_worker', '--mode', 'local', '--once']);
        const analyzed = await request(context.app.getHttpServer())
          .get(`/api/v1/files/${fileId}/analysis`)
          .set('Authorization', owner.authorization)
          .expect(200);
        expect((analyzed.body as { status: string }).status).toBe('SUCCEEDED');
      }
      const response = await request(context.app.getHttpServer())
        .post('/api/v1/model-jobs')
        .set('Authorization', owner.authorization)
        .send(
          interpreted(context.app, owner.user.id, {
            plan: {
              generative: { mode: kind, promptEn: 'A small simple toy box.' },
              operations: kind === 'GENERATE' ? [{ op: 'KEYRING_LOOP' }] : [],
            },
            ...(fileId
              ? { sourceFileId: fileId }
              : { output: { maxDimensionMm: 40 } }),
          }),
        )
        .expect(202);
      const jobId = modelJobResponseSchema.parse(response.body).jobId;
      await run([resolve(__dirname, 'support/gpu-worker-entry.py')]);
      const [gpu] = await context.db
        .select()
        .from(s.modelJobs)
        .where(eq(s.modelJobs.publicId, jobId));
      expect(gpu!.status).toBe('WAITING_CPU');
      const output = gpu!.gpuOutput as {
        files: Record<string, { key: string; sizeBytes: number }>;
        mmPerUnit?: number;
      };
      expect(
        Object.keys(output.files).sort((a, b) => a.localeCompare(b)),
      ).toEqual(['baked.glb', 'concept.png']);
      for (const entry of Object.values(output.files))
        expect(
          storage.objects.get(entry.key)?.bytes?.length === entry.sizeBytes,
        ).toBe(true);
      if (kind === 'SHAPE_EDIT')
        expect(output.mmPerUnit).toBeCloseTo(25.4 / 0.99999, 5);
      else expect(output.mmPerUnit).toBeUndefined();
      await run(['-m', 'nl3d_worker', '--mode', 'local', '--once']);
      const final = await request(context.app.getHttpServer())
        .get(`/api/v1/model-jobs/${jobId}`)
        .set('Authorization', owner.authorization)
        .expect(200);
      const job = modelJobResponseSchema.parse(final.body);
      expect(job.status).toBe('SUCCEEDED');
      expect(job.result?.files.map((file) => file.name)).toEqual([
        'result.stl',
        'preview.glb',
      ]);
      const [saved] = await context.db
        .select()
        .from(s.modelJobs)
        .where(eq(s.modelJobs.publicId, jobId));
      if (kind === 'SHAPE_EDIT') {
        // 배율 자체는 GPU 출력에서 엄격히 확인했다. 기존 CPU의 출력용 격자화 뒤 크기는 격자 두 칸 범위로 확인한다.
        const printable = saved!.result!.printable as { voxel_mm: number };
        expect(Math.abs(job.result!.mesh.bboxMm.x - 25.4)).toBeLessThanOrEqual(
          2 * printable.voxel_mm,
        );
      }
      for (const artifact of saved!.result!.files as {
        key: string;
        sizeBytes: number;
      }[])
        expect(
          storage.objects.get(artifact.key)?.bytes?.length ===
            artifact.sizeBytes,
        ).toBe(true);
      console.log(
        'GPU173_E2E',
        JSON.stringify({
          kind,
          status: job.status,
          elapsedMs: Math.round(performance.now() - began),
        }),
      );
    },
  );
});
