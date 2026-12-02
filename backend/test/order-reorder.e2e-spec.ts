import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, like, sql } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import { quoteResponseSchema } from '../src/ai/quote-intake.schema';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

/** 다시 견적 API (docs/api.md 7장, ERD 6.10, 정의서 F3-06). 주문은 실제 주문 API로 만든다 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const code = (body: unknown) => (body as ErrorBody).error.code;
const details = (body: unknown) => (body as ErrorBody).error.details;
// 새 견적(POST /quotes)과 같은 하루 생성 한도 카운터
const dailyKey = (userId: string) => 'quote-create:USER:' + userId;

describeIfDb('주문 품목 다시 견적 API (e2e)', () => {
  let context: OrderAuthHarness;
  const http = () => request(context.app.getHttpServer());
  const reorder = (orderNo: string, authorization?: string, body?: object) => {
    const pending = http().post(`/api/v1/orders/${orderNo}/reorder`);
    if (authorization) pending.set('Authorization', authorization);
    return body === undefined ? pending : pending.send(body);
  };

  /** 품목 2개 주문. 1번은 필수(BASIC)·선택(SANDING) 후공정, 2번은 지금 없는 재질 */
  async function order() {
    const fixture = await authenticatedOrder(context, 'REVIEWING');
    const items = await context.db
      .select()
      .from(s.orderItems)
      .where(eq(s.orderItems.orderId, fixture.orderId))
      .orderBy(asc(s.orderItems.itemNo));
    await context.db
      .update(s.orderItems)
      .set({ finishCodes: ['BASIC', 'SANDING'] })
      .where(eq(s.orderItems.id, items[0]!.id));
    await context.db
      .update(s.orderItems)
      .set({ materialCode: 'OLD_RESIN', layerHeightMm: '0.05' })
      .where(eq(s.orderItems.id, items[1]!.id));
    return { ...fixture, items };
  }
  const quoteCount = async (customerId: string) =>
    (
      await context.db
        .select({ n: count() })
        .from(s.quotes)
        .where(eq(s.quotes.customerId, customerId))
    )[0]!.n;

  beforeAll(async () => {
    context = await createOrderAuthHarness();
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  }, 30000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(() => context.db.execute(sql`DELETE FROM rate_limit_counters`));

  it('전 품목을 같은 파일로 새 DRAFT 견적에 담고 지금 정책에서 고를 수 있는 옵션만 채운다', async () => {
    const f = await order();
    const res = await reorder(f.orderNo, f.customer.authorization).expect(201);
    const quote = quoteResponseSchema.parse(res.body);
    expect(quote.status).toBe('DRAFT');
    const files = await context.db
      .select({ id: s.uploadedFiles.id, publicId: s.uploadedFiles.publicId })
      .from(s.uploadedFiles);
    const fileRef = (id: string) => files.find((x) => x.id === id)!.publicId;
    expect(quote.items).toEqual([
      {
        itemNo: 1,
        file: { fileId: fileRef(f.items[0]!.fileId), name: 'fixture-0.stl' },
        // 필수 BASIC은 빼고(계산 때 서버가 넣음) 두께는 지금도 고를 수 있어 유지
        options: {
          materialCode: 'STD_GREY',
          quantity: 10,
          finishCodes: ['SANDING'],
          layerHeightMm: 0.1,
        },
        draftOptions: {
          materialCode: 'STD_GREY',
          quantity: 10,
          finishCodes: ['BASIC', 'SANDING'],
          layerHeightMm: 0.1,
        },
      },
      {
        itemNo: 2,
        file: { fileId: fileRef(f.items[1]!.fileId), name: 'fixture-1.obj' },
        // 지금 없는 재질은 재질·후공정·두께를 비우고 수량만
        options: {
          materialCode: null,
          quantity: 10,
          finishCodes: [],
          layerHeightMm: null,
        },
        draftOptions: {
          materialCode: 'OLD_RESIN',
          quantity: 10,
          finishCodes: ['BASIC_POST'],
          layerHeightMm: 0.05,
        },
      },
    ]);
    const [saved] = await context.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.quoteNo, quote.quoteNo));
    expect(saved).toMatchObject({
      customerId: f.customer.user.id,
      sourceOrderId: f.orderId,
      status: 'DRAFT',
      currentRevisionNo: null,
      requestText: null,
      customerNote: null,
      requestedDueDate: null,
      specFileId: null,
    });
    // 가격은 아직 없다 (견적 받기 때 현재 정책으로 계산)
    const [revisions] = await context.db
      .select({ n: count() })
      .from(s.quoteRevisions)
      .where(eq(s.quoteRevisions.quoteId, saved!.id));
    expect(revisions!.n).toBe(0);
    // 다시 조회해도 원래 옵션이 보인다
    const got = await http()
      .get(`/api/v1/quotes/${quote.quoteNo}`)
      .set('Authorization', f.customer.authorization)
      .expect(200);
    expect(quoteResponseSchema.parse(got.body).items).toEqual(quote.items);
    // 원래 주문은 그대로
    const [original] = await context.db
      .select({ status: s.orders.status })
      .from(s.orders)
      .where(eq(s.orders.id, f.orderId));
    expect(original!.status).toBe('RECEIVED');
  });

  it('itemNos로 고른 품목만 1번부터 담고, 본문 없이도 전 품목이다', async () => {
    const f = await order();
    const picked = quoteResponseSchema.parse(
      (
        await reorder(f.orderNo, f.customer.authorization, {
          itemNos: [f.items[1]!.itemNo],
        }).expect(201)
      ).body,
    );
    expect(
      picked.items.map((i) => [i.itemNo, i.draftOptions?.materialCode]),
    ).toEqual([[1, 'OLD_RESIN']]);
    const all = quoteResponseSchema.parse(
      (await reorder(f.orderNo, f.customer.authorization).expect(201)).body,
    );
    expect(all.items).toHaveLength(2);
    // 다른 견적이 새로 생겼다 (같은 요청을 다시 보내면 견적이 하나 더 생긴다)
    expect(all.quoteNo).not.toBe(picked.quoteNo);
  });

  it('취소된 주문도 다시 견적할 수 있다', async () => {
    const f = await order();
    await context.db
      .update(s.orders)
      .set({ status: 'CANCELLED' })
      .where(eq(s.orders.id, f.orderId));
    const res = await reorder(f.orderNo, f.customer.authorization).expect(201);
    expect(quoteResponseSchema.parse(res.body).status).toBe('DRAFT');
  });

  it('토큰 없음·비회원 세션 401, 무효 토큰 401, 직원 403, 남의 주문·없는 주문 404', async () => {
    const f = await order();
    let res = await reorder(f.orderNo).expect(401);
    expect(code(res.body)).toBe('LOGIN_REQUIRED');
    const guest = await http()
      .post('/api/v1/guest-session')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .expect(204);
    res = await http()
      .post(`/api/v1/orders/${f.orderNo}/reorder`)
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .set('Cookie', guest.get('Set-Cookie') ?? [])
      .expect(401);
    expect(code(res.body)).toBe('LOGIN_REQUIRED');
    res = await reorder(f.orderNo, 'Bearer invalid').expect(401);
    expect(code(res.body)).toBe('UNAUTHORIZED');
    res = await reorder(f.orderNo, f.staff.authorization).expect(403);
    expect(code(res.body)).toBe('FORBIDDEN');
    const other = await registerAndLogin(context);
    // 남의 주문이면 본문이 틀려도 404 (본문 검증 결과를 보여 주지 않는다)
    res = await reorder(f.orderNo, other.authorization, { itemNos: [] }).expect(
      404,
    );
    expect(code(res.body)).toBe('NOT_FOUND');
    await reorder('ORD-000000-0000', f.customer.authorization).expect(404);
    expect(await quoteCount(other.user.id)).toBe(0);
  });

  it('itemNos 빈 배열·중복·이 주문에 없는 번호·모르는 필드는 400', async () => {
    const f = await order();
    const another = await order();
    const no = f.items[0]!.itemNo;
    for (const body of [
      { itemNos: [] },
      { itemNos: [no, no] },
      { itemNos: [another.items[0]!.itemNo] },
      { itemNos: [no], note: 'x' },
    ]) {
      const res = await reorder(
        f.orderNo,
        f.customer.authorization,
        body,
      ).expect(400);
      expect(code(res.body)).toBe('VALIDATION_FAILED');
    }
    const res = await reorder(f.orderNo, f.customer.authorization, {
      itemNos: [another.items[0]!.itemNo],
    }).expect(400);
    expect(details(res.body)).toEqual({
      fields: [{ path: 'itemNos', reason: '이 주문의 품목 번호가 아닙니다' }],
    });
  });

  it('원본 파일 삭제 410·무효 422 (details.itemNo), 실패는 하루 한도를 세지 않는다', async () => {
    const f = await order();
    const before = await quoteCount(f.customer.user.id);
    await context.db
      .update(s.uploadedFiles)
      .set({ deletedAt: new Date() })
      .where(eq(s.uploadedFiles.id, f.items[1]!.fileId));
    let res = await reorder(f.orderNo, f.customer.authorization).expect(410);
    expect([code(res.body), details(res.body)]).toEqual([
      'FILE_DELETED',
      { itemNo: f.items[1]!.itemNo },
    ]);
    // 삭제된 품목을 빼면 된다
    await reorder(f.orderNo, f.customer.authorization, {
      itemNos: [f.items[0]!.itemNo],
    }).expect(201);
    await context.db
      .update(s.uploadedFiles)
      .set({ status: 'INVALID' })
      .where(eq(s.uploadedFiles.id, f.items[0]!.fileId));
    res = await reorder(f.orderNo, f.customer.authorization, {
      itemNos: [f.items[0]!.itemNo],
    }).expect(422);
    expect([code(res.body), details(res.body)]).toEqual([
      'FILE_INVALID',
      { itemNo: f.items[0]!.itemNo },
    ]);
    expect(await quoteCount(f.customer.user.id)).toBe(before + 1);
    const [counter] = await context.db
      .execute<{ count: number }>(
        sql`SELECT count FROM rate_limit_counters WHERE counter_key = ${dailyKey(f.customer.user.id)}`,
      )
      .then((r) => r.rows);
    expect(counter?.count).toBe(1);
  });

  it('DRAFT 50개가 있어도 만들고, 하루 생성 한도(새 견적과 공유)를 넘으면 429 DAILY_QUOTE_LIMIT', async () => {
    const f = await order();
    await context.db.insert(s.quotes).values(
      Array.from({ length: 50 }, (_, index) => ({
        id: randomUUID(),
        quoteNo: `Q-990101-${String(index).padStart(4, '0')}-${randomUUID().slice(0, 4)}`,
        customerId: f.customer.user.id,
      })),
    );
    await reorder(f.orderNo, f.customer.authorization).expect(201);
    // 새 견적 99건을 만든 것과 같은 상태
    await context.db.execute(
      sql`UPDATE rate_limit_counters SET count = 100 WHERE counter_key = ${dailyKey(f.customer.user.id)}`,
    );
    const before = await quoteCount(f.customer.user.id);
    const res = await reorder(f.orderNo, f.customer.authorization).expect(429);
    expect([code(res.body), details(res.body)]).toEqual([
      'RATE_LIMITED',
      { reason: 'DAILY_QUOTE_LIMIT' },
    ]);
    // 같은 카운터라 새 견적도 같은 사유로 막힌다. 하루 한도는 DRAFT 상한 뒤에 세므로(S15P31D110-282) 넣어 둔 DRAFT를 버린다
    await context.db
      .update(s.quotes)
      .set({ deletedAt: new Date() })
      .where(like(s.quotes.quoteNo, 'Q-990101-%'));
    const created = await http()
      .post('/api/v1/quotes')
      .set('Authorization', f.customer.authorization)
      .send({})
      .expect(429);
    expect(details(created.body)).toEqual({ reason: 'DAILY_QUOTE_LIMIT' });
    expect(await quoteCount(f.customer.user.id)).toBe(before);
    const drafts = await context.db
      .select({ n: count() })
      .from(s.quotes)
      .where(
        and(
          eq(s.quotes.customerId, f.customer.user.id),
          eq(s.quotes.status, 'DRAFT'),
        ),
      );
    expect(drafts[0]!.n).toBe(51);
  });
});
