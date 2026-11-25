import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request, { type Test } from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { downloadUrlResponseSchema } from '../src/files/files.schema';
import { orderCreatedResponseSchema } from '../src/orders/order-creation.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  createOrderAuthHarness,
  markPaid,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { createOrderFixture } from './support/order-creation.fixture';
import { measured } from './support/quote-calculation.fixture';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

type File = typeof s.uploadedFiles.$inferSelect;

/**
 * 고객은 직접 올린 파일만 원본을 받는다. 말로 만든 결과는 주문 · 결제 뒤에도 원본을 주지 않는다 (S15P31D110-452).
 * 운영자는 그대로 받고, 뷰어용 PREVIEW는 줄인 미리보기 메시만 준다. 작품 복사본은 exhibit-model-quote, 시연 결과는 model-job-master-mode
 */
describeIfDb('고객 원본 받기 제한 (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;
  let customer: OrderLogin;
  let staff: OrderLogin;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    customer = await registerAndLogin(harness);
    staff = await registerAndLogin(harness, 'OPERATOR');
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
  });

  const http = () => request(harness.app.getHttpServer());
  const as = (pending: Test, actor: OrderLogin) =>
    pending.set('Authorization', actor.authorization);
  const download = (actor: OrderLogin, file: File, query = '') =>
    as(
      http().get(`/api/v1/files/${file.publicId}/download-url${query}`),
      actor,
    );
  const errorCode = (res: { body: unknown }) =>
    (res.body as ErrorBody).error.code;

  /** 고객이 서명 PUT으로 올린 파일처럼 (POST /files/upload-url의 임시 키) */
  async function markUploaded(file: File) {
    await harness.db
      .update(s.uploadedFiles)
      .set({ uploadKey: `uploads/${randomUUID().replaceAll('-', '')}.stl` })
      .where(eq(s.uploadedFiles.id, file.id));
  }

  /** 말로 만들기 결과를 확정(accept)한 파일처럼: 작업 결과 키를 출처로 남기고 작업이 가리킨다 */
  async function markGenerated(file: File) {
    const jobId = `mjb_${randomUUID().slice(0, 10)}`;
    await harness.db
      .update(s.uploadedFiles)
      .set({ uploadKey: `model-jobs/${jobId}/attempt/result.stl` })
      .where(eq(s.uploadedFiles.id, file.id));
    await harness.db.insert(s.modelJobs).values({
      id: randomUUID(),
      publicId: jobId,
      customerId: customer.user.id,
      kind: 'GENERATE',
      plan: { generative: { subject: 'cat' }, operations: [] },
      output: { maxDimensionMm: 40, minWallMm: 0.6 },
      status: 'SUCCEEDED',
      jobDeadlineAt: new Date(Date.now() + 30 * 60_000),
      finishedAt: new Date(),
      resultFileId: file.id,
    });
  }

  it('말로 만든 결과는 주문 · 결제 뒤에도 403, 직접 올린 파일 · 운영자 · PREVIEW는 받는다', async () => {
    const fixture = await createOrderFixture(harness.db, {
      owner: customer.user,
    });
    const [generated, uploaded] = fixture.files as [File, File];
    await markGenerated(generated);
    await markUploaded(uploaded);

    const expectDenied = async () => {
      const denied = await download(customer, generated).expect(403);
      expect(errorCode(denied)).toBe('FILE_DOWNLOAD_NOT_ALLOWED');
    };
    await expectDenied();
    // 서명 URL을 만들지 않는다
    expect(storage.calls.some((c) => c.op === 'presignGet')).toBe(false);
    await download(customer, uploaded).expect(200);
    const original = downloadUrlResponseSchema.parse(
      (await download(staff, generated).expect(200)).body,
    );
    expect(original.source).toBe('ORIGINAL');
    // 화면용 PREVIEW: 줄인 미리보기 메시가 없으면 원본 대신 409, 생기면 그것만 준다 (S15P31D110-452)
    const unavailable = await download(
      customer,
      generated,
      '?purpose=PREVIEW',
    ).expect(409);
    expect(errorCode(unavailable)).toBe('PREVIEW_UNAVAILABLE');
    await download(customer, uploaded, '?purpose=PREVIEW').expect(200);
    const display = `analyses/${generated.id}/preview-mm.stl`;
    await measured(harness, generated, { previewStorageKey: display });
    const shown = downloadUrlResponseSchema.parse(
      (await download(customer, generated, '?purpose=PREVIEW').expect(200))
        .body,
    );
    expect(shown.source).toBe('PREVIEW');
    expect(shown.url).toContain(display);

    // 주문하고 결제가 확인돼도 고객에게는 원본을 주지 않는다
    const created = await as(http().post('/api/v1/orders'), customer)
      .set('Idempotency-Key', randomUUID())
      .send(fixture.command)
      .expect(201);
    const { orderNo } = orderCreatedResponseSchema.parse(created.body);
    const [order] = await harness.db
      .select({ id: s.orders.id })
      .from(s.orders)
      .where(eq(s.orders.orderNo, orderNo));
    await markPaid(harness, order!.id);
    await expectDenied();
    await download(customer, uploaded).expect(200);
    await download(staff, generated).expect(200);
  });

  it('판정 순서: 남의 파일 404, 삭제 410이 403보다 먼저', async () => {
    const fixture = await createOrderFixture(harness.db, {
      owner: customer.user,
    });
    const [generated] = fixture.files as [File];
    await markGenerated(generated);
    const stranger = await registerAndLogin(harness);
    await download(stranger, generated).expect(404);
    await harness.db
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, generated.id));
    expect(errorCode(await download(customer, generated).expect(410))).toBe(
      'FILE_DELETED',
    );
  });
});
