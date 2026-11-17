import { randomUUID } from 'node:crypto';
import { and, count, eq, isNull } from 'drizzle-orm';
import request from 'supertest';
import { sha256Hex } from '../src/auth/auth-crypto';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import {
  revisionDetailSchema,
  revisionListSchema,
} from '../src/quotes/quote.schema';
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

/** S15P31D110-202 옵션 변경(POST /quotes/{quoteNo}/revisions)·리비전 조회 (docs/api.md 5장, ERD 4.16) */
let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
const provider = {
  embeddingVersion: 'quote-test-v1',
  embedShape: jest.fn(),
};
const QUOTED_NOTICE =
  '이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.';
const error = (body: unknown, code: string, details?: object) =>
  expect(body).toMatchObject({
    error: { code, ...(details ? { details } : {}) },
  });
const opt = (quantity = 1) => ({
  materialCode: 'STD_GREY',
  quantity,
  finishCodes: [],
});
const server = () => request(context.app.getHttpServer());

/** 품목마다 분석을 끝내고 견적 받기까지 한 QUOTED 견적 (리비전 1) */
async function quoted(count = 1) {
  const f = await quoteFixture(context, count, { quantity: 1 });
  for (const file of f.files) await measured(context, file);
  const result = quoteResult(
    (await quoteRequest(context, f, 'finalize').expect(201)).body,
  );
  expect(result.status).toBe('QUOTED');
  return f;
}
function revise(
  f: QuoteFixture,
  body: unknown,
  key?: string,
  authorization = f.customer.authorization,
) {
  const pending = server()
    .post(`/api/v1/quotes/${f.quoteNo}/revisions`)
    .set('Authorization', authorization)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
  return key ? pending.set('Idempotency-Key', key) : pending;
}
async function newFile(
  f: QuoteFixture,
  patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
) {
  const id = randomUUID();
  const [file] = await context.db
    .insert(s.uploadedFiles)
    .values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: f.customer.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'added.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    })
    .returning();
  if (!file) throw new Error('새 품목 파일 준비 실패');
  return file;
}
async function revisionCount(quoteId: string) {
  const [row] = await context.db
    .select({ n: count() })
    .from(s.quoteRevisions)
    .where(eq(s.quoteRevisions.quoteId, quoteId));
  return row?.n;
}
const workingItems = (quoteId: string) =>
  context.db
    .select()
    .from(s.quoteItems)
    .where(
      and(eq(s.quoteItems.quoteId, quoteId), isNull(s.quoteItems.removedAt)),
    )
    .orderBy(s.quoteItems.itemNo);
async function quoteRow(quoteId: string) {
  const [row] = await context.db
    .select()
    .from(s.quotes)
    .where(eq(s.quotes.id, quoteId));
  if (!row) throw new Error('견적 행이 없습니다');
  return row;
}
async function history() {
  const id = randomUUID();
  await context.db.insert(s.printHistory).values({
    id,
    historyNo: `PH-${id.slice(0, 12)}`,
    printedDate: new Date('2026-10-01'),
    materialCode: 'STD_GREY',
    layerHeightMm: '0.1',
    quantity: 1,
    predictedPrintSeconds: 100,
    actualPrintSeconds: 120,
    predictedMaterialMm3: '1000',
    actualMaterialMm3: '1100',
    embedding: [1, 0],
    embeddingVersion: 'quote-test-v1',
  });
}
async function asGuest(f: QuoteFixture) {
  const guestId = randomUUID();
  const token = randomUUID();
  await context.db.insert(s.guestSessions).values({
    id: guestId,
    tokenHash: sha256Hex(token),
    expiresAt: new Date(Date.now() + 86400000),
  });
  await context.db
    .update(s.uploadedFiles)
    .set({ ownerId: null, guestSessionId: guestId })
    .where(eq(s.uploadedFiles.id, f.files[0]!.id));
  await context.db
    .update(s.quotes)
    .set({ customerId: null, guestSessionId: guestId })
    .where(eq(s.quotes.id, f.quote.id));
  return (call: request.Test) =>
    call
      .set('Cookie', `orinu_guest=${token}`)
      .set('X-Requested-With', 'XMLHttpRequest');
}

describe('202 옵션 변경·리비전 조회', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue(provider),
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
    provider.embedShape
      .mockReset()
      .mockResolvedValue({ vector: [1, 0], embeddingVersion: 'quote-test-v1' });
    await context.db.delete(s.ragMatches);
    await context.db.delete(s.printHistory);
  });

  it('옵션을 바꾸면 다음 차수로 QUOTED, 유효기간을 새로 시작하고 작업 품목도 맞춘다 (acceptReview가 있어도 검토 없으면 QUOTED)', async () => {
    const f = await quoted(2);
    const soon = new Date(Date.now() + 3600000);
    await context.db
      .update(s.quotes)
      .set({ expiresAt: soon })
      .where(eq(s.quotes.id, f.quote.id));
    const result = quoteResult(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt(2) },
            { itemNo: 2, ...opt(1) },
          ],
          acceptReview: true,
        }).expect(201)
      ).body,
    );
    expect(result).toMatchObject({ status: 'QUOTED', revisionNo: 2 });
    expect(result.items.map((i) => i.options.quantity)).toEqual([2, 1]);
    expect(new Date(result.expiresAt!).getTime()).toBeGreaterThan(
      soon.getTime() + 13 * 86400000,
    );
    expect(await revisionCount(f.quote.id)).toBe(2);
    const old = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .innerJoin(
        s.quoteRevisions,
        eq(s.quoteRevisions.id, s.quoteRevisionItems.quoteRevisionId),
      )
      .where(
        and(
          eq(s.quoteRevisions.quoteId, f.quote.id),
          eq(s.quoteRevisions.revisionNo, 1),
        ),
      );
    expect(old.map((r) => r.quote_revision_items.quantity)).toEqual([1, 1]);
    expect((await workingItems(f.quote.id)).map((i) => i.quantity)).toEqual([
      2, 1,
    ]);
    // 다음 미리보기는 바뀐 옵션에서 시작한다
    const preview = await quoteRequest(context, f, 'estimate').expect(200);
    expect(
      (preview.body as { items: { options: { quantity: number } }[] }).items[0]
        ?.options.quantity,
    ).toBe(2);
  });

  it('품목을 빼고 새 파일을 넣으면 뺀 번호를 다시 쓰지 않는다', async () => {
    const f = await quoted(2);
    const added = await newFile(f);
    await measured(context, added);
    const result = quoteResult(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: added.publicId, ...opt(3) },
          ],
        }).expect(201)
      ).body,
    );
    expect(result.items.map((i) => [i.itemNo, i.file.fileId])).toEqual([
      [1, f.files[0]!.publicId],
      [3, added.publicId],
    ]);
    expect(
      (await workingItems(f.quote.id)).map((i) => [i.itemNo, i.quantity]),
    ).toEqual([
      [1, 1],
      [3, 3],
    ]);
  });

  it('검토 대상이면 확인 없이는 409로 저장하지 않고, acceptReview면 IN_REVIEW와 검토 건을 만든다 (같은 키 재사용·재생)', async () => {
    const f = await quoted();
    const key = randomUUID();
    const body = { baseRevisionNo: 1, items: [{ itemNo: 1, ...opt(100) }] };
    error(
      (await revise(f, body, key).expect(409)).body,
      'REVIEW_CONFIRMATION_REQUIRED',
      {
        reviewNotice: QUOTED_NOTICE,
        reviewItemNos: [1],
      },
    );
    expect(await revisionCount(f.quote.id)).toBe(1);
    expect((await workingItems(f.quote.id))[0]?.quantity).toBe(1);
    expect((await quoteRow(f.quote.id)).status).toBe('QUOTED');
    // 409는 키에 저장하지 않으므로 같은 키로 확인을 붙여 다시 보낼 수 있다
    const accepted = { ...body, acceptReview: true };
    const first = await revise(f, accepted, key).expect(201);
    const result = quoteResult(first.body);
    expect(result).toMatchObject({
      status: 'IN_REVIEW',
      revisionNo: 2,
      expiresAt: null,
      review: { reviewItemNos: [1] },
    });
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    expect(task?.reasons).toContainEqual({ code: 'QUANTITY_LIMIT', itemNo: 1 });
    const replay = await revise(f, accepted, key).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(await revisionCount(f.quote.id)).toBe(2);
    // 검토 중에는 바꿀 수 없다
    error(
      (
        await revise(
          f,
          { ...accepted, baseRevisionNo: 2 },
          randomUUID(),
        ).expect(409)
      ).body,
      'QUOTE_NOT_EDITABLE',
    );
  });

  it('비회원은 검토 대상이면 acceptReview와 상관없이 401, 검토가 없으면 바꾸고 목록을 본다', async () => {
    const f = await quoted();
    const guest = await asGuest(f);
    const post = (body: object) =>
      guest(server().post(`/api/v1/quotes/${f.quoteNo}/revisions`)).send(body);
    error(
      (
        await post({
          baseRevisionNo: 1,
          items: [{ itemNo: 1, ...opt(100) }],
          acceptReview: true,
        }).expect(401)
      ).body,
      'LOGIN_REQUIRED',
      { reason: 'REVIEW_REQUIRED' },
    );
    expect(await revisionCount(f.quote.id)).toBe(1);
    await post({ baseRevisionNo: 1, items: [{ itemNo: 1, ...opt(2) }] }).expect(
      201,
    );
    const list = revisionListSchema.parse(
      (
        await guest(
          server().get(`/api/v1/quotes/${f.quoteNo}/revisions`),
        ).expect(200)
      ).body,
    );
    expect(list.items.map((r) => r.revisionNo)).toEqual([1, 2]);
  });

  it('수동 단가 리비전은 옵션이 같아도 검토 대상이다 (MANUAL_PRICE_CHANGE)', async () => {
    const f = await quoted();
    await context.db
      .update(s.quoteRevisionItems)
      .set({ pricingSource: 'MANUAL' })
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    const body = { baseRevisionNo: 1, items: [{ itemNo: 1, ...opt() }] };
    error(
      (await revise(f, body).expect(409)).body,
      'REVIEW_CONFIRMATION_REQUIRED',
      {
        reviewItemNos: [],
      },
    );
    await revise(f, { ...body, acceptReview: true }).expect(201);
    const [task] = await context.db
      .select()
      .from(s.reviewTasks)
      .where(eq(s.reviewTasks.quoteId, f.quote.id));
    expect(task?.reasons).toContainEqual({ code: 'MANUAL_PRICE_CHANGE' });
  });

  it('분석이 끝났는데 제작 검사가 덜 끝난 새 품목은 검토 대상이고, 가격은 먼저 낸다 (ANALYSIS_FAILED)', async () => {
    const f = await quoted();
    const added = await newFile(f);
    await measured(context, added, { wallThicknessP01Mm: null });
    const body = {
      baseRevisionNo: 1,
      items: [
        { itemNo: 1, ...opt() },
        { fileId: added.publicId, ...opt() },
      ],
    };
    error(
      (await revise(f, body).expect(409)).body,
      'REVIEW_CONFIRMATION_REQUIRED',
      {
        reviewItemNos: [2],
      },
    );
    const result = quoteResult(
      (await revise(f, { ...body, acceptReview: true }).expect(201)).body,
    );
    expect(result.status).toBe('IN_REVIEW');
    // 제작 검사 측정만 빠지면 가격은 먼저 내고 운영자 확인으로 보낸다 (2026-11-17)
    expect(result.items[1]?.price).not.toBeNull();
    const list = revisionListSchema.parse(
      (
        await server()
          .get(`/api/v1/quotes/${f.quoteNo}/revisions`)
          .set('Authorization', f.customer.authorization)
          .expect(200)
      ).body,
    );
    expect(list.items[0]?.totalWithVat).toBeGreaterThan(0);
    expect(list.items[1]?.itemsCount).toBe(2);
    expect(list.items[1]?.totalWithVat).toBeGreaterThan(0);
  });

  it('분석 대기 중인 새 품목이 있으면 409 QUOTE_NOT_READY, 작업 품목도 그대로다', async () => {
    const f = await quoted();
    const added = await newFile(f);
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: added.publicId, ...opt() },
          ],
        }).expect(409)
      ).body,
      'QUOTE_NOT_READY',
      { itemNos: [2] },
    );
    expect((await workingItems(f.quote.id)).map((i) => i.itemNo)).toEqual([1]);
    expect(await revisionCount(f.quote.id)).toBe(1);
  });

  it('오래된 baseRevisionNo는 409 QUOTE_REVISION_CHANGED, 리비전을 추가하지 않는다 (api.md 13장 시나리오 4)', async () => {
    const f = await quoted();
    const body = { baseRevisionNo: 1, items: [{ itemNo: 1, ...opt(2) }] };
    await revise(f, body).expect(201);
    error((await revise(f, body).expect(409)).body, 'QUOTE_REVISION_CHANGED');
    expect(await revisionCount(f.quote.id)).toBe(2);
  });

  it.each([false, true])(
    '다른 키로 동시에 바꾸면 하나만 저장하고 나머지는 새로고침 안내 (한쪽이 새 파일 추가: %s)',
    async (addFile) => {
      const f = await quoted();
      const body = { baseRevisionNo: 1, items: [{ itemNo: 1, ...opt(2) }] };
      const added = await newFile(f);
      await measured(context, added);
      // 새 품목이 먼저 저장되면 다른 요청은 잠그지 않은 파일의 품목을 보게 된다 → 그래도 QUOTE_NOT_READY가 아니라 기준 리비전 409
      const other = addFile
        ? {
            baseRevisionNo: 1,
            items: [
              { itemNo: 1, ...opt() },
              { fileId: added.publicId, ...opt() },
            ],
          }
        : body;
      const results = await Promise.all([
        revise(f, other, randomUUID()),
        revise(f, body, randomUUID()),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      error(
        results.find((r) => r.status === 409)?.body,
        'QUOTE_REVISION_CHANGED',
      );
      expect(await revisionCount(f.quote.id)).toBe(2);
    },
  );

  it.each([
    ['IN_REVIEW', null, 409, 'QUOTE_NOT_EDITABLE'],
    ['ACCEPTED', null, 409, 'QUOTE_NOT_EDITABLE'],
    ['REJECTED', null, 409, 'QUOTE_NOT_EDITABLE'],
    ['EXPIRED', null, 410, 'QUOTE_EXPIRED'],
    ['QUOTED', -1000, 410, 'QUOTE_EXPIRED'],
  ] as const)(
    '%s(기한 %s)는 기준 리비전보다 먼저 %i %s',
    async (status, offset, code, name) => {
      const f = await quoted();
      await context.db
        .update(s.quotes)
        .set({
          status,
          ...(offset === null
            ? {}
            : { expiresAt: new Date(Date.now() + offset) }),
        })
        .where(eq(s.quotes.id, f.quote.id));
      error(
        (
          await revise(f, {
            baseRevisionNo: 99,
            items: [{ itemNo: 1, ...opt() }],
          }).expect(code)
        ).body,
        name,
      );
    },
  );

  it('확정 전(DRAFT)은 409, 남의 견적은 404, 직원은 403', async () => {
    const draft = await quoteFixture(context);
    const body = { baseRevisionNo: 1, items: [{ itemNo: 1, ...opt() }] };
    error((await revise(draft, body).expect(409)).body, 'QUOTE_NOT_EDITABLE');
    const f = await quoted();
    const other = await registerAndLogin(context);
    error(
      (await revise(f, body, undefined, other.authorization).expect(404)).body,
      'NOT_FOUND',
    );
    const staff = await registerAndLogin(context, 'OPERATOR');
    await revise(f, body, undefined, staff.authorization).expect(403);
  });

  it.each([
    ['빈 품목', []],
    ['없는 품목 번호', [{ itemNo: 9, ...opt() }]],
    [
      '중복 번호',
      [
        { itemNo: 1, ...opt() },
        { itemNo: 1, ...opt() },
      ],
    ],
    ['번호와 파일을 함께', [{ itemNo: 1, fileId: 'fil_x', ...opt() }]],
    ['수량 범위', [{ itemNo: 1, ...opt(10001) }]],
  ])('품목 목록 오류(%s)는 400', async (_, items) => {
    const f = await quoted();
    error(
      (await revise(f, { baseRevisionNo: 1, items }).expect(400)).body,
      'VALIDATION_FAILED',
    );
  });

  it.each([
    ['비활성 재질', { materialCode: 'NOPE' }, 'VALIDATION_FAILED'],
    ['지원하지 않는 레이어 두께', { layerHeightMm: 0.2 }, 'VALIDATION_FAILED'],
    [
      '재질과 맞지 않는 후공정',
      { finishCodes: ['CLEAR_COAT'] },
      'MATERIAL_FINISH_INCOMPATIBLE',
    ],
  ])('옵션 오류(%s)는 400 + itemNo', async (_, patch, code) => {
    const f = await quoted();
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [{ itemNo: 1, ...opt(), ...patch }],
        }).expect(400)
      ).body,
      code,
      { itemNo: 1 },
    );
  });

  it.each([
    ['남의 파일', { ownerId: null }, 404, 'NOT_FOUND', undefined],
    [
      '사양서',
      { kind: 'SPEC_DOC' as const },
      400,
      'VALIDATION_FAILED',
      undefined,
    ],
    ['삭제된 파일', { deletedAt: new Date() }, 410, 'FILE_DELETED', 2],
    ['업로드 중', { status: 'UPLOADING' as const }, 409, 'FILE_NOT_READY', 2],
    ['해석 불가', { status: 'INVALID' as const }, 422, 'FILE_INVALID', 2],
  ])('새 품목 파일이 %s면 %i %s', async (_, patch, status, code, itemNo) => {
    const f = await quoted();
    const other = await registerAndLogin(context);
    const added = await newFile(f, {
      ...patch,
      ...('ownerId' in patch ? { ownerId: other.user.id } : {}),
    });
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: added.publicId, ...opt() },
          ],
        }).expect(status)
      ).body,
      code,
      itemNo === undefined ? undefined : { itemNo },
    );
  });

  it.each([
    ['원본 삭제', { deletedAt: new Date() }, 410, 'FILE_DELETED'],
    ['해석 불가', { status: 'INVALID' as const }, 422, 'FILE_INVALID'],
  ])('기존 품목 파일이 %s면 %i', async (_, patch, status, code) => {
    const f = await quoted();
    await context.db
      .update(s.uploadedFiles)
      .set(patch)
      .where(eq(s.uploadedFiles.id, f.files[0]!.id));
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [{ itemNo: 1, ...opt() }],
        }).expect(status)
      ).body,
      code,
      { itemNo: 1 },
    );
  });

  it('새 품목 번호가 99를 넘으면 400', async () => {
    const f = await quoted();
    await context.db.insert(s.quoteItems).values({
      id: randomUUID(),
      quoteId: f.quote.id,
      itemNo: 99,
      fileId: f.files[0]!.id,
      removedAt: new Date(),
    });
    const added = await newFile(f);
    await measured(context, added);
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: added.publicId, ...opt() },
          ],
        }).expect(400)
      ).body,
      'VALIDATION_FAILED',
    );
  });

  it('오류가 겹치면 처리 순서대로: 기준 리비전 → 품목 목록 → 파일 → 분석 중 → 옵션', async () => {
    const f = await quoted();
    const pending = await newFile(f);
    const invalid = await newFile(f, { status: 'INVALID' });
    const bad = { itemNo: 1, ...opt(), materialCode: 'NOPE' };
    error(
      (
        await revise(f, {
          baseRevisionNo: 2,
          items: [{ itemNo: 9, ...opt() }],
        }).expect(409)
      ).body,
      'QUOTE_REVISION_CHANGED',
    );
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 9, ...opt() },
            { fileId: invalid.publicId, ...opt() },
          ],
        }).expect(400)
      ).body,
      'VALIDATION_FAILED',
    );
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: pending.publicId, ...opt() },
            { fileId: invalid.publicId, ...opt() },
          ],
        }).expect(422)
      ).body,
      'FILE_INVALID',
    );
    error(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [bad, { fileId: pending.publicId, ...opt() }],
        }).expect(409)
      ).body,
      'QUOTE_NOT_READY',
    );
  });

  it('요청 글 키워드·needsReview는 다시 보지 않고, 요청 원문이 남은 품목은 원문을 지운다', async () => {
    const f = await quoted();
    await context.db
      .update(s.quotes)
      .set({ requestText: '의료용 부품', needsReview: true })
      .where(eq(s.quotes.id, f.quote.id));
    await context.db
      .update(s.quoteItems)
      .set({ requestedMaterialText: '투명 재질로' })
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    const result = quoteResult(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [{ itemNo: 1, ...opt() }],
        }).expect(201)
      ).body,
    );
    expect(result.status).toBe('QUOTED');
    expect((await workingItems(f.quote.id))[0]?.requestedMaterialText).toBe(
      null,
    );
    const [item] = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .innerJoin(
        s.quoteRevisions,
        eq(s.quoteRevisions.id, s.quoteRevisionItems.quoteRevisionId),
      )
      .where(
        and(
          eq(s.quoteRevisions.quoteId, f.quote.id),
          eq(s.quoteRevisions.revisionNo, 2),
        ),
      );
    expect(item?.quote_revision_items.requestedMaterialText).toBeNull();
  });

  it.each([
    ['바꿈', '2099-02-01', '2099-02-01'],
    ['지움', null, null],
    ['생략', undefined, '2099-01-01'],
  ])(
    '희망 납기 %s → 견적과 리비전에 %s',
    async (_, requestedDueDate, expected) => {
      const f = await quoted();
      await context.db
        .update(s.quotes)
        .set({ requestedDueDate: new Date('2099-01-01') })
        .where(eq(s.quotes.id, f.quote.id));
      const result = quoteResult(
        (
          await revise(f, {
            baseRevisionNo: 1,
            items: [{ itemNo: 1, ...opt() }],
            requestedDueDate,
          }).expect(201)
        ).body,
      );
      expect(result.requestedDueDate).toBe(expected);
      const detail = revisionDetailSchema.parse(
        (
          await server()
            .get(`/api/v1/quotes/${f.quoteNo}/revisions/2`)
            .set('Authorization', f.customer.authorization)
            .expect(200)
        ).body,
      );
      expect(detail.requestedDueDate).toBe(expected);
    },
  );

  it('새 파일의 임베딩이 없으면 잠금 밖에서 만들어 계산한다 (RAG_UNAVAILABLE로 검토하지 않음)', async () => {
    await history();
    const f = await quoted();
    const added = await newFile(f);
    await measured(context, added, { embedding: null, embeddingVersion: null });
    provider.embedShape.mockClear();
    const result = quoteResult(
      (
        await revise(f, {
          baseRevisionNo: 1,
          items: [
            { itemNo: 1, ...opt() },
            { fileId: added.publicId, ...opt() },
          ],
        }).expect(201)
      ).body,
    );
    expect(provider.embedShape).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('QUOTED');
  });

  it('목록·상세: 고객은 원가·근거 없이, 운영자는 원가·마진·RAG 근거까지 본다', async () => {
    await history();
    const f = await quoted();
    await revise(f, {
      baseRevisionNo: 1,
      items: [{ itemNo: 1, ...opt(2) }],
    }).expect(201);
    const staff = await registerAndLogin(context, 'OPERATOR');
    const get = (path: string, authorization: string) =>
      server()
        .get(`/api/v1/quotes/${f.quoteNo}/revisions${path}`)
        .set('Authorization', authorization)
        .expect(200);
    for (const authorization of [
      f.customer.authorization,
      staff.authorization,
    ]) {
      const list = revisionListSchema.parse(
        (await get('', authorization)).body,
      );
      expect(list.items).toEqual([
        expect.objectContaining({
          revisionNo: 1,
          current: false,
          createdByType: 'CUSTOMER',
          changeReason: null,
          itemsCount: 1,
        }),
        expect.objectContaining({ revisionNo: 2, current: true }),
      ]);
    }
    const customer = revisionDetailSchema.parse(
      (await get('/1', f.customer.authorization)).body,
    );
    expect(customer).toMatchObject({ revisionNo: 1, current: false });
    expect(customer.items[0]?.options.quantity).toBe(1);
    expect(customer.items[0]).not.toHaveProperty('ragMatches');
    expect(customer.items[0]?.price).not.toHaveProperty('materialCost');
    const operator = revisionDetailSchema.parse(
      (await get('/1', staff.authorization)).body,
    );
    expect(operator.items[0]?.price?.materialCost).toEqual(expect.any(Number));
    expect(operator.items[0]?.ragMatches).toEqual([
      expect.objectContaining({ rank: 1, excluded: false }),
    ]);
  });

  it('조회: 남의 견적 404, 확정 전은 빈 목록, 없는 차수 404, 숫자가 아닌 차수 400', async () => {
    const draft = await quoteFixture(context);
    const other = await registerAndLogin(context);
    const get = (path: string, authorization: string) =>
      server()
        .get(`/api/v1/quotes/${draft.quoteNo}/revisions${path}`)
        .set('Authorization', authorization);
    expect(
      (await get('', draft.customer.authorization).expect(200)).body,
    ).toEqual({ items: [] });
    error((await get('', other.authorization).expect(404)).body, 'NOT_FOUND');
    // DB integer 범위 밖 번호도 500이 아니라 없는 차수
    for (const path of ['/1', '/0', '/99999999999'])
      error(
        (await get(path, draft.customer.authorization).expect(404)).body,
        'NOT_FOUND',
      );
    for (const path of ['/abc', '/1.5'])
      error(
        (await get(path, draft.customer.authorization).expect(400)).body,
        'VALIDATION_FAILED',
      );
  });
});
