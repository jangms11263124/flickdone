import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import {
  modelJobAcceptedSchema,
  modelJobPreviewUrlsSchema,
  modelJobResponseSchema,
} from '../src/model-jobs/model-jobs.schema';
import { fileResponseSchema } from '../src/files/files.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * 175: 다 만든 결과 등록(accept)·미리보기 서명 URL (docs/ai/213-nl3d-contract.md 7.1·8장, docs/api.md 14장).
 * 실제 인증·일회용 PostgreSQL. 저장소는 메모리 가짜이고, 결과는 CPU 워커가 저장한 모양 그대로 DB에 넣는다
 */
let context: OrderAuthHarness;
const storage = new FakeObjectStorage();
const api = () => request(context.app.getHttpServer());
const code = (body: unknown) =>
  (body as { error: { code: string } }).error.code;

const PRINT_BYTES = 8_123_456;
const PLAN = {
  generative: { mode: 'GENERATE', promptEn: 'A small toy box.' },
  operations: [],
};

type Kind = 'GENERATE' | 'PRECISE_EDIT';
type Status = (typeof s.modelJobStatus.enumValues)[number];

/** CPU 워커(nl3d_worker/execution.py)·GPU complete가 저장하는 결과 모양으로 작업을 만든다 */
async function storedJob(
  owner: OrderLogin,
  {
    kind = 'GENERATE',
    status = 'SUCCEEDED',
    putObjects = true,
  }: { kind?: Kind; status?: Status; putObjects?: boolean } = {},
) {
  const jobId = `mjb_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
  const attempt = randomUUID();
  const key = (name: string) => `model-jobs/${jobId}/${attempt}/${name}`;
  let sourceFileId: string | null = null;
  if (kind === 'PRECISE_EDIT') {
    sourceFileId = randomUUID();
    await context.db.insert(s.uploadedFiles).values({
      id: sourceFileId,
      publicId: `fil_${sourceFileId.slice(0, 18)}`,
      ownerId: owner.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'box.stl',
      uploadKey: `uploads/${sourceFileId}`,
      storageKey: `files/${sourceFileId}`,
    });
  }
  const sha = 'a'.repeat(64);
  await context.db.insert(s.modelJobs).values({
    id: randomUUID(),
    publicId: jobId,
    customerId: owner.user.id,
    kind,
    sourceFileId,
    plan:
      kind === 'GENERATE'
        ? PLAN
        : { generative: null, operations: [{ op: 'KEYRING_LOOP' }] },
    output: { maxDimensionMm: 40, minWallMm: 0.6 },
    status,
    jobDeadlineAt: new Date(Date.now() + 30 * 60_000),
    finishedAt: status === 'SUCCEEDED' ? new Date() : null,
    gpuOutput:
      kind === 'GENERATE'
        ? {
            attemptId: randomUUID(),
            seed: 7,
            files: {
              'baked.glb': { key: key('baked.glb'), sizeBytes: 4_000_000 },
              'concept.png': { key: key('concept.png'), sizeBytes: 900_000 },
            },
            timingSeconds: {},
          }
        : null,
    result:
      status === 'SUCCEEDED'
        ? {
            files: [
              {
                name: 'result.stl',
                role: 'PRINT',
                contentType: 'model/stl',
                key: key('result.stl'),
                sizeBytes: PRINT_BYTES,
                sha256: sha,
              },
              {
                name: 'preview.glb',
                role: 'PREVIEW',
                contentType: 'model/gltf-binary',
                key: key('preview.glb'),
                sizeBytes: 4_133_280,
                sha256: sha,
              },
            ],
            mesh: {
              bboxMm: { x: 26.1, y: 22.4, z: 40 },
              volumeMm3: 9120.5,
              triangleCount: 300000,
              isWatertight: true,
              components: 1,
            },
            dfmPreview: { verdict: 'PASS', unmeasured: [], checks: [] },
            warnings: [],
          }
        : null,
  });
  if (putObjects) {
    storage.put(key('result.stl'), PRINT_BYTES, 'model/stl');
    storage.put(key('preview.glb'), 4_133_280, 'model/gltf-binary');
  }
  return { jobId, resultKey: key('result.stl') };
}

const accept = (owner: OrderLogin, jobId: string) =>
  api()
    .post(`/api/v1/model-jobs/${jobId}/accept`)
    .set('Authorization', owner.authorization);
const previewUrls = (owner: OrderLogin, jobId: string) =>
  api()
    .get(`/api/v1/model-jobs/${jobId}/preview-url`)
    .set('Authorization', owner.authorization);

describe('자연어 3D 결과 등록·미리보기 (e2e)', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    storage.reset();
    // 시험마다 고객을 새로 가입시키므로 가입·로그인 횟수 제한을 비운다
    await context.db.delete(s.rateLimitCounters);
  });

  it('결과를 새 불변 키로 복사해 MM 파일로 등록하고 형상 분석을 건다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId, resultKey } = await storedJob(owner);
    const res = await accept(owner, jobId).expect(200);
    const { fileId } = modelJobAcceptedSchema.parse(res.body);

    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    expect(file).toMatchObject({
      ownerId: owner.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      sizeBytes: PRINT_BYTES,
      uploadKey: resultKey,
      deletedAt: null,
    });
    // 작업 결과 키를 그대로 가리키지 않는다(파일을 지워도 작업 결과는 남는다)
    expect(file!.storageKey).toMatch(/^files\/[0-9a-f]{32}\.stl$/);
    expect(storage.objects.get(file!.storageKey!)?.sizeBytes).toBe(PRINT_BYTES); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    expect(storage.objects.has(resultKey)).toBe(true);

    const [analysis] = await context.db
      .select()
      .from(s.analysisJobs)
      .where(eq(s.analysisJobs.fileId, file!.id));
    expect(analysis).toMatchObject({ status: 'QUEUED', trigger: 'UPLOAD' });
    expect(file!.currentAnalysisJobId).toBe(analysis!.id);

    const fileView = fileResponseSchema.parse(
      (
        await api()
          .get(`/api/v1/files/${fileId}`)
          .set('Authorization', owner.authorization)
          .expect(200)
      ).body,
    );
    expect(fileView).toMatchObject({
      fileId,
      unit: 'MM',
      status: 'UPLOADED',
      analysis: { status: 'QUEUED' },
    });

    const job = modelJobResponseSchema.parse(
      (
        await api()
          .get(`/api/v1/model-jobs/${jobId}`)
          .set('Authorization', owner.authorization)
          .expect(200)
      ).body,
    );
    expect(job.resultFileId).toBe(fileId);

    // 고객 파일로 등록돼도 말로 만든 결과의 원본은 주지 않는다. 분석은 화면용 미리보기를 요구하고,
    // 그 미리보기가 생기기 전 PREVIEW는 원본 대신 기다리게 한다 (S15P31D110-452)
    const denied = await api()
      .get(`/api/v1/files/${fileId}/download-url`)
      .set('Authorization', owner.authorization)
      .expect(403);
    expect((denied.body as ErrorBody).error.code).toBe(
      'FILE_DOWNLOAD_NOT_ALLOWED',
    );
    const pending = await api()
      .get(`/api/v1/files/${fileId}/download-url?purpose=PREVIEW`)
      .set('Authorization', owner.authorization)
      .expect(409);
    expect((pending.body as ErrorBody).error.code).toBe('FILE_NOT_READY');
    const [registered] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    const [event] = await context.db
      .select({ payload: s.outboxEvents.payload })
      .from(s.outboxEvents)
      .where(eq(s.outboxEvents.aggregateId, registered!.currentAnalysisJobId!)); // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
    expect(event?.payload).toMatchObject({
      settings: { displayPreview: true },
    });
  });

  it('다시 부르면 같은 fileId이고 파일을 하나만 만든다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    const [first, second] = await Promise.all([
      accept(owner, jobId).expect(200),
      accept(owner, jobId).expect(200),
    ]);
    const third = await accept(owner, jobId).expect(200);
    const ids = [first, second, third].map(
      (res) => modelJobAcceptedSchema.parse(res.body).fileId,
    );
    expect(new Set(ids).size).toBe(1);
    const files = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.ownerId, owner.user.id));
    expect(files).toHaveLength(1);
    expect(storage.calls.filter((call) => call.op === 'copy')).toHaveLength(1);
  });

  describe('등록 파일 이름 (S15P31D110-289)', () => {
    const nameOf = async (fileId: string) =>
      (
        await context.db
          .select({ name: s.uploadedFiles.originalName })
          .from(s.uploadedFiles)
          .where(eq(s.uploadedFiles.publicId, fileId))
      )[0]?.name;
    const acceptAs = (owner: OrderLogin, jobId: string, body: object) =>
      accept(owner, jobId).send(body);
    const jobRow = async (jobId: string) =>
      (
        await context.db
          .select()
          .from(s.modelJobs)
          .where(eq(s.modelJobs.publicId, jobId))
      )[0]!;

    it('보낸 이름으로 등록하고 .stl을 붙인다. 다시 불러도 처음 이름 그대로', async () => {
      const owner = await registerAndLogin(context);
      const { jobId } = await storedJob(owner);
      const { fileId } = modelJobAcceptedSchema.parse(
        (
          await acceptAs(owner, jobId, {
            fileName: '  아기 고양이 피규어  ',
          }).expect(200)
        ).body,
      );
      expect(await nameOf(fileId)).toBe('아기 고양이 피규어.stl');
      const again = modelJobAcceptedSchema.parse(
        (await acceptAs(owner, jobId, { fileName: '다른 이름' }).expect(200))
          .body,
      );
      expect(again.fileId).toBe(fileId);
      expect(await nameOf(fileId)).toBe('아기 고양이 피규어.stl');

      const other = await storedJob(owner);
      const upper = modelJobAcceptedSchema.parse(
        (
          await acceptAs(owner, other.jobId, { fileName: '키링.STL' }).expect(
            200,
          )
        ).body,
      );
      expect(await nameOf(upper.fileId)).toBe('키링.stl');

      // 상한은 .stl을 뗀 줄기 기준이다
      const long = await storedJob(owner);
      const longName = modelJobAcceptedSchema.parse(
        (
          await acceptAs(owner, long.jobId, {
            fileName: `${'가'.repeat(100)}.stl`,
          }).expect(200)
        ).body,
      );
      expect(await nameOf(longName.fileId)).toBe(`${'가'.repeat(100)}.stl`);
    });

    it('이름을 보내지 않으면 원본_수정 → 생성 대상 이름 → 작업 번호 순으로 정한다', async () => {
      const owner = await registerAndLogin(context);
      const edit = await storedJob(owner, { kind: 'PRECISE_EDIT' });
      const edited = modelJobAcceptedSchema.parse(
        (await accept(owner, edit.jobId).expect(200)).body,
      );
      expect(await nameOf(edited.fileId)).toBe('box_수정.stl');

      // 다 만든 작업(box_수정)을 원본으로 다시 고치면 _수정을 겹쳐 붙이지 않는다
      const again = await storedJob(owner, { kind: 'PRECISE_EDIT' });
      const againRow = await jobRow(again.jobId);
      await context.db
        .update(s.modelJobs)
        .set({
          sourceFileId: null,
          sourceJobId: (await jobRow(edit.jobId)).id,
        })
        .where(eq(s.modelJobs.id, againRow.id));
      const twice = modelJobAcceptedSchema.parse(
        (await accept(owner, again.jobId).expect(200)).body,
      );
      expect(await nameOf(twice.fileId)).toBe('box_수정.stl');

      // 긴 원본 이름: _수정을 떼고 97자로 자른 뒤 붙인다("…_수_수정"이 되지 않는다)
      for (const [source, expected] of [
        [`${'가'.repeat(95)}_수정.stl`, `${'가'.repeat(95)}_수정.stl`],
        [`${'가'.repeat(120)}.stl`, `${'가'.repeat(97)}_수정.stl`],
      ]) {
        const job = await storedJob(owner, { kind: 'PRECISE_EDIT' });
        await context.db
          .update(s.uploadedFiles)
          .set({ originalName: source })
          .where(
            eq(s.uploadedFiles.id, (await jobRow(job.jobId)).sourceFileId!), // NOSONAR 단언을 빼면 tsc 오류(strictNullChecks)
          );
        const longEdit = modelJobAcceptedSchema.parse(
          (await accept(owner, job.jobId).expect(200)).body,
        );
        expect(await nameOf(longEdit.fileId)).toBe(expected);
      }

      const named = await storedJob(owner);
      await context.db
        .update(s.modelJobs)
        .set({
          plan: {
            ...PLAN,
            generative: { ...PLAN.generative, subject: 'cute kitten/figure' },
          },
        })
        .where(eq(s.modelJobs.publicId, named.jobId));
      const subject = modelJobAcceptedSchema.parse(
        (await accept(owner, named.jobId).expect(200)).body,
      );
      expect(await nameOf(subject.fileId)).toBe('cute kitten_figure.stl');

      const plain = await storedJob(owner);
      const fallback = modelJobAcceptedSchema.parse(
        (await accept(owner, plain.jobId).expect(200)).body,
      );
      expect(await nameOf(fallback.fileId)).toBe(`${plain.jobId}.stl`);
    });

    it.each([
      ['경로 문자', { fileName: '../a/b' }],
      ['제어문자', { fileName: 'a\nb' }],
      ['빈 이름', { fileName: '   ' }],
      ['100자 초과', { fileName: '가'.repeat(101) }],
      ['.stl을 떼고 100자 초과', { fileName: `${'가'.repeat(101)}.stl` }],
      ['확장자뿐', { fileName: '.stl' }],
      ['공백과 확장자뿐', { fileName: '  .STL ' }],
      ['모르는 칸', { name: 'x' }],
    ])('%s이면 400이고 파일을 만들지 않는다', async (_label, body) => {
      const owner = await registerAndLogin(context);
      const { jobId } = await storedJob(owner);
      const res = await acceptAs(owner, jobId, body).expect(400);
      expect(res.body).toMatchObject({
        error: { code: 'VALIDATION_FAILED' },
      });
      expect(
        await context.db
          .select({ id: s.uploadedFiles.id })
          .from(s.uploadedFiles)
          .where(eq(s.uploadedFiles.ownerId, owner.user.id)),
      ).toEqual([]);
    });

    it('남의 작업이면 본문이 틀려도 404가 먼저다', async () => {
      const owner = await registerAndLogin(context);
      const other = await registerAndLogin(context);
      const { jobId } = await storedJob(owner);
      await acceptAs(other, jobId, { fileName: 'a/b' }).expect(404);
    });
  });

  it('등록한 파일을 지웠으면 새 파일을 등록한다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    const { fileId } = modelJobAcceptedSchema.parse(
      (await accept(owner, jobId).expect(200)).body,
    );
    await context.db
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.publicId, fileId));
    const again = modelJobAcceptedSchema.parse(
      (await accept(owner, jobId).expect(200)).body,
    );
    expect(again.fileId).not.toBe(fileId);
  });

  it.each(['WAITING_GPU', 'CPU_RUNNING', 'FAILED', 'CANCELED'] as const)(
    '%s 작업은 등록·미리보기 모두 409 MODEL_JOB_NOT_SUCCEEDED',
    async (status) => {
      const owner = await registerAndLogin(context);
      const { jobId } = await storedJob(owner, { status });
      const res = await accept(owner, jobId).expect(409);
      expect(code(res.body)).toBe('MODEL_JOB_NOT_SUCCEEDED');
      expect(
        (res.body as { error: { details: { status: string } } }).error.details
          .status,
      ).toBe(status);
      expect(code((await previewUrls(owner, jobId).expect(409)).body)).toBe(
        'MODEL_JOB_NOT_SUCCEEDED',
      );
    },
  );

  it('남의 작업과 없는 작업은 404, 로그인 없으면 401', async () => {
    const owner = await registerAndLogin(context);
    const other = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    expect(code((await accept(other, jobId).expect(404)).body)).toBe(
      'NOT_FOUND',
    );
    expect(code((await previewUrls(other, jobId).expect(404)).body)).toBe(
      'NOT_FOUND',
    );
    await accept(owner, 'mjb_doesnotexist000000').expect(404);
    await api().post(`/api/v1/model-jobs/${jobId}/accept`).expect(401);
  });

  it('결과 객체가 저장소에 없으면 410이고 파일을 만들지 않는다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner, { putObjects: false });
    expect(code((await accept(owner, jobId).expect(410)).body)).toBe(
      'MODEL_JOB_RESULT_GONE',
    );
    const files = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.ownerId, owner.user.id));
    expect(files).toHaveLength(0);
  });

  it('복사본 크기가 다르면 503으로 롤백하고 다시 부르면 등록된다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    storage.copySizeDelta = 1;
    expect(code((await accept(owner, jobId).expect(503)).body)).toBe(
      'STORAGE_UNAVAILABLE',
    );
    const [job] = await context.db
      .select()
      .from(s.modelJobs)
      .where(eq(s.modelJobs.publicId, jobId));
    expect(job!.resultFileId).toBeNull();
    storage.copySizeDelta = 0;
    await accept(owner, jobId).expect(200);
  });

  it('복사 중 탈퇴가 끼어들면 탈퇴는 등록 커밋을 기다렸다가 새 파일까지 지운다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    let reached!: () => void;
    let release!: () => void;
    const paused = new Promise<void>((resolve) => (reached = resolve));
    storage.copyGate = () => {
      reached();
      return new Promise<void>((resolve) => (release = resolve));
    };
    // 등록이 계정 공유 잠금을 쥔 채 복사에서 멈춘 사이 탈퇴를 보낸다
    const accepting = accept(owner, jobId).then((res) => res);
    await paused;
    let withdrawn = false;
    const withdrawing = api()
      .delete('/api/v1/me')
      .set('Authorization', owner.authorization)
      .send({ password: owner.password })
      .then((res) => {
        withdrawn = true;
        return res;
      });
    let withdrawnWhilePaused: boolean;
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      withdrawnWhilePaused = withdrawn;
    } finally {
      // 단언이 실패해도 멈춘 복사를 풀어야 요청·앱 종료가 끝난다
      storage.copyGate = null;
      release();
    }
    const [accepted, withdrawal] = await Promise.all([accepting, withdrawing]);
    expect(withdrawnWhilePaused).toBe(false); // 탈퇴의 배타 잠금이 등록 커밋을 기다린다
    expect(accepted.status).toBe(200);
    expect(withdrawal.status).toBe(204);
    const { fileId } = modelJobAcceptedSchema.parse(accepted.body);
    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.publicId, fileId));
    expect(file!.deletedAt).not.toBeNull();
  });

  it('생성 결과는 미리보기 · 그림 URL을 5분 기한으로 주고 색 있는 모양(baked.glb)은 주지 않는다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner);
    const before = Date.now();
    const urls = modelJobPreviewUrlsSchema.parse(
      (await previewUrls(owner, jobId).expect(200)).body,
    );
    expect(urls.previewGlbUrl).toContain(`model-jobs/${jobId}/`);
    expect(urls.previewGlbUrl).toContain('preview.glb');
    expect(urls).not.toHaveProperty('bakedGlbUrl');
    expect(urls.conceptImageUrl).toContain('concept.png');
    const ttl = Date.parse(urls.expiresAt) - before;
    expect(ttl).toBeGreaterThan(290_000);
    expect(ttl).toBeLessThanOrEqual(305_000);
    const signed = storage.calls.filter((call) => call.op === 'presignGet');
    expect(signed.map((call) => call.options?.contentType)).toEqual([
      'model/gltf-binary',
      'image/png',
    ]);
  });

  it('정밀 편집 결과는 그림이 null이다', async () => {
    const owner = await registerAndLogin(context);
    const { jobId } = await storedJob(owner, { kind: 'PRECISE_EDIT' });
    const urls = modelJobPreviewUrlsSchema.parse(
      (await previewUrls(owner, jobId).expect(200)).body,
    );
    expect(urls.previewGlbUrl).toContain('preview.glb');
    expect(urls.conceptImageUrl).toBeNull();
  });
});
