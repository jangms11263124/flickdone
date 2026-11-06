import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { quoteResponseSchema } from '../src/ai/quote-intake.schema';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import {
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  measured,
  quoteFixture,
  quoteRequest,
  quoteResult,
  type QuoteFixture,
} from './support/quote-calculation.fixture';

/** S15P31D110-276 접수 응답의 붙은 사양서 (specFile). interpreted는 견적 받기의 키워드 검토 판정과 같다 */
let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
const server = () => request(context.app.getHttpServer());
const intake = (body: unknown) => quoteResponseSchema.parse(body);

async function specDoc(f: QuoteFixture, name = '도면.pdf') {
  const id = randomUUID();
  const [file] = await context.db
    .insert(s.uploadedFiles)
    .values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: f.customer.user.id,
      kind: 'SPEC_DOC',
      format: 'PDF',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: name,
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
    })
    .returning();
  if (!file) throw new Error('사양서 준비 실패');
  return file;
}
const patchQuote = (f: QuoteFixture, body: object) =>
  server()
    .patch(`/api/v1/quotes/${f.quoteNo}`)
    .set('Authorization', f.customer.authorization)
    .send(body)
    .expect(200);
const getQuote = (f: QuoteFixture, authorization = f.customer.authorization) =>
  server()
    .get(`/api/v1/quotes/${f.quoteNo}`)
    .set('Authorization', authorization)
    .expect(200);
/** 그 사양서를 넘긴 해석 회차 기록 (schemaValid: 결과 형식이 맞음 = 성공, result.stale: 해석하는 사이 조건이 바뀜) */
const interpretLog = (
  f: QuoteFixture,
  fileId: string,
  schemaValid: boolean,
  result: Record<string, unknown> = {},
) =>
  context.db.insert(s.aiCallLogs).values({
    id: randomUUID(),
    quoteId: f.quote.id,
    kind: 'INTERPRET',
    round: 1,
    attemptNo: 1,
    inputFileId: fileId,
    schemaValid,
    result,
  });

describe('276 접수 응답의 붙은 사양서', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue({
        embeddingVersion: 'quote-test-v1',
        embedShape: () =>
          Promise.resolve({
            vector: [1, 0],
            embeddingVersion: 'quote-test-v1',
          }),
      }),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('사양서가 없으면 만들기·조회 모두 specFile null', async () => {
    const f = await quoteFixture(context);
    const created = await server()
      .post('/api/v1/quotes')
      .set('Authorization', f.customer.authorization)
      .send({ requestText: '사양서 없음' })
      .expect(201);
    expect(intake(created.body).specFile).toBeNull();
    expect(intake((await getQuote(f)).body).specFile).toBeNull();
  });

  it('붙이기·바꾸기·빼기가 PATCH·조회·품목 수정 응답에 그대로 보인다', async () => {
    const f = await quoteFixture(context);
    const first = await specDoc(f, '첫 도면.pdf');
    const attached = intake(
      (await patchQuote(f, { specFileId: first.publicId })).body,
    );
    expect(attached.specFile).toEqual({
      fileId: first.publicId,
      name: '첫 도면.pdf',
      interpreted: false,
    });
    expect(intake((await getQuote(f)).body).specFile).toEqual(
      attached.specFile,
    );
    const itemPatched = await server()
      .patch(`/api/v1/quotes/${f.quoteNo}/items/1`)
      .set('Authorization', f.customer.authorization)
      .send({ quantity: 2 })
      .expect(200);
    expect(intake(itemPatched.body).specFile?.fileId).toBe(first.publicId);
    const second = await specDoc(f, '새 도면.pdf');
    const replaced = intake(
      (await patchQuote(f, { specFileId: second.publicId })).body,
    );
    expect(replaced.specFile).toMatchObject({
      fileId: second.publicId,
      name: '새 도면.pdf',
    });
    expect(
      intake((await patchQuote(f, { specFileId: null })).body).specFile,
    ).toBeNull();
  });

  it('견적 생성에 붙인 사양서도 응답에 있다', async () => {
    const f = await quoteFixture(context);
    const spec = await specDoc(f);
    const created = await server()
      .post('/api/v1/quotes')
      .set('Authorization', f.customer.authorization)
      .send({ specFileId: spec.publicId })
      .expect(201);
    expect(intake(created.body).specFile).toEqual({
      fileId: spec.publicId,
      name: '도면.pdf',
      interpreted: false,
    });
  });

  it('interpreted는 지금 사양서로 성공한 해석만 센다 (이전 사양서·형식 틀린 결과는 아님)', async () => {
    const f = await quoteFixture(context);
    const old = await specDoc(f, '옛 도면.pdf');
    await patchQuote(f, { specFileId: old.publicId });
    await interpretLog(f, old.id, true);
    const spec = await specDoc(f);
    await patchQuote(f, { specFileId: spec.publicId });
    await interpretLog(f, spec.id, false);
    expect(intake((await getQuote(f)).body).specFile?.interpreted).toBe(false);
    await interpretLog(f, spec.id, true);
    expect(intake((await getQuote(f)).body).specFile?.interpreted).toBe(true);
  });

  it('해석하는 사이 조건이 바뀐 회차(stale)는 읽은 것으로 치지 않는다 (S15P31D110-281)', async () => {
    const f = await quoteFixture(context);
    const spec = await specDoc(f);
    await patchQuote(f, { specFileId: spec.publicId });
    await interpretLog(f, spec.id, true, { stale: true });
    expect(intake((await getQuote(f)).body).specFile?.interpreted).toBe(false);
    await interpretLog(f, spec.id, true, { stale: false });
    expect(intake((await getQuote(f)).body).specFile?.interpreted).toBe(true);
  });

  it('stale 회차만 있으면 견적 받기는 사양서 미확인 키워드 검토로 간다 (S15P31D110-281)', async () => {
    const f = await quoteFixture(context, 1, { quantity: 1 });
    await measured(context, f.files[0]!);
    const spec = await specDoc(f);
    await patchQuote(f, { specFileId: spec.publicId });
    await interpretLog(f, spec.id, true, { stale: true });
    const result = quoteResult(
      (await quoteRequest(context, f, 'finalize').expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    const tasks = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    expect(tasks.some((t) => t.reasons.some((r) => r.code === 'KEYWORD'))).toBe(
      true,
    );
  });

  it.each([false, true])(
    'interpreted=%s와 견적 받기의 키워드 검토 판정이 같다',
    async (interpreted) => {
      const f = await quoteFixture(context, 1, { quantity: 1 });
      await measured(context, f.files[0]!);
      const spec = await specDoc(f);
      await patchQuote(f, { specFileId: spec.publicId });
      if (interpreted) await interpretLog(f, spec.id, true);
      expect(intake((await getQuote(f)).body).specFile?.interpreted).toBe(
        interpreted,
      );
      const result = quoteResult(
        (await quoteRequest(context, f, 'finalize').expect(201)).body,
      );
      expect(result.status).toBe(interpreted ? 'QUOTED' : 'IN_REVIEW');
      const tasks = await context.db
        .select()
        .from(s.reviewTasks)
        .where(eq(s.reviewTasks.quoteId, f.quote.id));
      expect(
        tasks.some((t) => t.reasons.some((r) => r.code === 'KEYWORD')),
      ).toBe(!interpreted);
    },
  );

  it('붙은 사양서 파일이 삭제됐으면 null', async () => {
    const f = await quoteFixture(context);
    const spec = await specDoc(f);
    await patchQuote(f, { specFileId: spec.publicId });
    await context.db
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, spec.id));
    expect(intake((await getQuote(f)).body).specFile).toBeNull();
  });

  it('운영자가 확정 전 견적을 조회해도 고객과 같은 접수용 형식이다', async () => {
    const f = await quoteFixture(context);
    const spec = await specDoc(f);
    await patchQuote(f, { specFileId: spec.publicId });
    await interpretLog(f, spec.id, true);
    const staff = await registerAndLogin(context, 'OPERATOR');
    const customerView = intake((await getQuote(f)).body);
    const staffView = intake((await getQuote(f, staff.authorization)).body);
    expect(staffView).toEqual(customerView);
    expect(staffView.interpretation).not.toBeNull();
  });
});
