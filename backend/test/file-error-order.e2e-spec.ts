import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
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

/**
 * S15P31D110-274 파일 오류 판정 순서 (ERD 1.9): 여러 파일의 오류가 겹치면 삭제 410 → 업로드 중 409 → 해석 불가 422,
 * 같은 종류면 앞 품목. 소유 404·종류 400은 그 앞. 견적 생성은 품목 위치(itemIndex, 0부터)를 알린다
 */
let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
type FileRow = typeof s.uploadedFiles.$inferSelect;
type Customer = Awaited<ReturnType<typeof registerAndLogin>>;
const server = () => request(context.app.getHttpServer());
const error = (body: unknown, code: string, details?: object) =>
  expect(body).toMatchObject({
    error: { code, ...(details ? { details } : {}) },
  });
const opt = { materialCode: 'STD_GREY', quantity: 1, finishCodes: [] };
const DELETED = { deletedAt: new Date() };
const UPLOADING = { status: 'UPLOADING' as const, storageKey: null };
const INVALID = { status: 'INVALID' as const };

async function ownFile(
  customer: Customer,
  patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
) {
  const id = randomUUID();
  const [file] = await context.db
    .insert(s.uploadedFiles)
    .values({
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
      ...patch,
    })
    .returning();
  if (!file) throw new Error('파일 준비 실패');
  return file;
}
const setFile = (file: FileRow, patch: Partial<FileRow>) =>
  context.db
    .update(s.uploadedFiles)
    .set(patch)
    .where(eq(s.uploadedFiles.id, file.id));
/** 1번 품목은 해석 불가, 2번 품목은 삭제(또는 업로드 중) → 앞 품목이 아니라 2번 */
async function breakFiles(f: QuoteFixture, second: Partial<FileRow> = DELETED) {
  await setFile(f.files[0]!, INVALID); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
  await setFile(f.files[1]!, second); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
}
async function quoted(quantity: number) {
  const f = await quoteFixture(context, 2, { quantity });
  for (const file of f.files) await measured(context, file);
  const result = quoteResult(
    (await quoteRequest(context, f, 'finalize').expect(201)).body,
  );
  return { f, result };
}

describe('274 파일 오류 판정 순서·견적 생성 품목 위치', () => {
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

  describe('견적 생성 POST /quotes', () => {
    const create = (customer: Customer, body: object) =>
      server()
        .post('/api/v1/quotes')
        .set('Authorization', customer.authorization)
        .send(body);

    it.each([
      ['2번째 품목 업로드 중', [{}, UPLOADING], 409, 'FILE_NOT_READY', 1],
      ['품목 해석 불가', [INVALID, {}], 422, 'FILE_INVALID', 0],
      ['품목 삭제', [DELETED, {}], 410, 'FILE_DELETED', 0],
      [
        '품목에 사양서',
        [{ kind: 'SPEC_DOC' as const, format: 'PDF' as const }, {}],
        400,
        'VALIDATION_FAILED',
        0,
      ],
      ['1번 해석 불가 + 2번 삭제', [INVALID, DELETED], 410, 'FILE_DELETED', 1],
      [
        '1번 해석 불가 + 2번 업로드 중',
        [INVALID, UPLOADING],
        409,
        'FILE_NOT_READY',
        1,
      ],
      [
        '1번 삭제된 사양서 + 2번 해석 불가',
        [
          { kind: 'SPEC_DOC' as const, format: 'PDF' as const, ...DELETED },
          INVALID,
        ],
        400,
        'VALIDATION_FAILED',
        0,
      ],
    ])(
      '%s → %i %s, itemIndex %i',
      async (_, patches, status, code, itemIndex) => {
        const customer = await registerAndLogin(context);
        const files = [];
        for (const patch of patches) files.push(await ownFile(customer, patch));
        const response = await create(customer, {
          items: files.map((f) => ({ fileId: f.publicId, ...opt })),
        }).expect(status);
        error(response.body, code, { itemIndex });
      },
    );

    it('남의 파일은 다른 품목의 오류보다 먼저 404이고 위치를 알리지 않는다', async () => {
      const customer = await registerAndLogin(context);
      const other = await registerAndLogin(context);
      const mine = await ownFile(customer, DELETED);
      const theirs = await ownFile(other);
      const response = await create(customer, {
        items: [mine, theirs].map((f) => ({ fileId: f.publicId, ...opt })),
      }).expect(404);
      error(response.body, 'NOT_FOUND');
      expect(response.body).not.toHaveProperty('error.details.itemIndex');
    });

    it('품목 해석 불가 + 사양서 삭제 → 사양서의 410, 위치 없음', async () => {
      const customer = await registerAndLogin(context);
      const part = await ownFile(customer, INVALID);
      const spec = await ownFile(customer, {
        kind: 'SPEC_DOC',
        format: 'PDF',
        ...DELETED,
      });
      const response = await create(customer, {
        items: [{ fileId: part.publicId, ...opt }],
        specFileId: spec.publicId,
      }).expect(410);
      error(response.body, 'FILE_DELETED');
      expect(response.body).not.toHaveProperty('error.details.itemIndex');
    });
  });

  it.each([
    ['estimate', DELETED, 410, 'FILE_DELETED'],
    ['estimate', UPLOADING, 409, 'FILE_NOT_READY'],
    ['finalize', DELETED, 410, 'FILE_DELETED'],
  ] as const)(
    '%s: 1번 해석 불가 + 2번 %j → 2번의 %i',
    async (action, second, status, code) => {
      const f = await quoteFixture(context, 2, { quantity: 1 });
      for (const file of f.files) await measured(context, file);
      await breakFiles(f, second);
      error(
        (await quoteRequest(context, f, action).expect(status)).body,
        code,
        { itemNo: 2 },
      );
    },
  );

  describe('옵션 변경 POST /quotes/{quoteNo}/revisions', () => {
    const revise = (f: QuoteFixture, items: object[]) =>
      server()
        .post(`/api/v1/quotes/${f.quoteNo}/revisions`)
        .set('Authorization', f.customer.authorization)
        .send({ baseRevisionNo: 1, items });

    it('기존 1번 해석 불가 + 2번 삭제 → 2번의 410', async () => {
      const { f } = await quoted(1);
      await breakFiles(f);
      const response = await revise(f, [
        { itemNo: 1, ...opt },
        { itemNo: 2, ...opt },
      ]).expect(410);
      error(response.body, 'FILE_DELETED', { itemNo: 2 });
    });

    it('새 파일: 내 사양서 + 남의 파일 → 종류 400보다 먼저 404', async () => {
      const { f } = await quoted(1);
      const other = await registerAndLogin(context);
      const spec = await ownFile(f.customer, {
        kind: 'SPEC_DOC',
        format: 'PDF',
      });
      const theirs = await ownFile(other);
      error(
        (
          await revise(f, [
            { itemNo: 1, ...opt },
            { fileId: spec.publicId, ...opt },
            { fileId: theirs.publicId, ...opt },
          ]).expect(404)
        ).body,
        'NOT_FOUND',
      );
    });
  });

  it('구매: 1번 해석 불가 + 2번 삭제 → 2번의 410', async () => {
    const { f, result } = await quoted(1);
    expect(result.status).toBe('QUOTED');
    await breakFiles(f);
    const response = await server()
      .post('/api/v1/orders')
      .set('Authorization', f.customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ quoteNo: f.quoteNo, revisionNo: result.revisionNo })
      .expect(410);
    error(response.body, 'FILE_DELETED', { itemNo: 2 });
  });

  it('다시 견적: 1번 해석 불가 + 2번 삭제 → 2번 주문 품목의 410', async () => {
    const { f, result } = await quoted(1);
    const ordered = await server()
      .post('/api/v1/orders')
      .set('Authorization', f.customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ quoteNo: f.quoteNo, revisionNo: result.revisionNo })
      .expect(201);
    const { orderNo } = ordered.body as { orderNo: string };
    await breakFiles(f);
    const response = await server()
      .post(`/api/v1/orders/${orderNo}/reorder`)
      .set('Authorization', f.customer.authorization)
      .send({})
      .expect(410);
    error(response.body, 'FILE_DELETED', { itemNo: `${orderNo}-02` });
  });

  it('검토 승인: 1번 해석 불가 + 2번 삭제 → 2번의 410', async () => {
    const { f, result } = await quoted(100);
    expect(result.status).toBe('IN_REVIEW');
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    await breakFiles(f);
    const operator = await registerAndLogin(context, 'OPERATOR');
    const response = await server()
      .post(`/api/v1/admin/review-tasks/${task!.publicId}/approve`)
      .set('Authorization', operator.authorization)
      .send({})
      .expect(410);
    error(response.body, 'FILE_DELETED', { itemNo: 2 });
  });
});
