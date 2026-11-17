import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import request from 'supertest';
import { z } from 'zod';
import {
  buildOpenApiDocument,
  errorResponseSchema,
} from '../src/common/openapi';
import { uuidv7 } from '../src/common/uuid';
import { PG_POOL } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { orderCreatedResponseSchema } from '../src/orders/order-creation.schema';
import { paymentDueDate } from '../src/orders/order-creation.service';
import { quoteListResponseSchema } from '../src/quotes/quote.schema';
import {
  orderDetailResponseSchema,
  orderEventsResponseSchema,
  orderListResponseSchema,
} from '../src/orders/order-query.schema';
import { createOrderFixture } from './support/order-creation.fixture';
import {
  createOrderAuthHarness,
  createServiceClient,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

let context: OrderAuthHarness;
type Login = Awaited<ReturnType<typeof registerAndLogin>>;
const pool = () => context.app.get<Pool>(PG_POOL);
const base = '/api/v1/orders';
function get(path: string, authorization?: string) {
  const pending = request(context.app.getHttpServer()).get(base + path);
  return authorization === undefined
    ? pending
    : pending.set('Authorization', authorization);
}
function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}
async function fixture(customer?: Login, due?: string) {
  const owner = customer ?? (await registerAndLogin(context));
  const quote = await createOrderFixture(context.db, {
    owner: owner.user,
    ...(due ? { dueDate: new Date(`${due}T00:00:00Z`) } : {}),
  });
  const created = orderCreatedResponseSchema.parse(
    (
      await request(context.app.getHttpServer())
        .post(base)
        .set('Authorization', owner.authorization)
        .set('Idempotency-Key', randomUUID())
        .send(quote.command)
        .expect(201)
    ).body,
  );
  const [order] = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.orderNo, created.orderNo));
  if (!order) throw new Error('조회 테스트 주문 없음');
  return { customer: owner, quote, order, created };
}
function service(scopes?: (typeof s.serviceClients.$inferInsert)['scopes']) {
  return createServiceClient(context, scopes);
}
async function review(
  f: Awaited<ReturnType<typeof fixture>>,
  staff: Login,
  key = randomUUID(),
) {
  return request(context.app.getHttpServer())
    .post(`${base}/${f.order.orderNo}/status-events`)
    .set('Authorization', staff.authorization)
    .set('Idempotency-Key', key)
    .send({ toStatus: 'REVIEWING' })
    .expect(201);
}
async function queue(f: Awaited<ReturnType<typeof fixture>>, staff: Login) {
  await review(f, staff);
  await request(context.app.getHttpServer())
    .post(`${base}/${f.order.orderNo}/payments/confirm`)
    .set('Authorization', staff.authorization)
    .send({
      amountKrw: 29700,
      method: 'BANK_TRANSFER',
      paidAt: '2026-10-22T00:00:00Z',
    })
    .expect(201);
  await request(context.app.getHttpServer())
    .post(`${base}/${f.order.orderNo}/status-events`)
    .set('Authorization', staff.authorization)
    .send({ toStatus: 'QUEUED' })
    .expect(201);
}
async function state(f: Awaited<ReturnType<typeof fixture>>) {
  const [order] = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, f.order.id));
  const events = await context.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, f.order.id));
  const payments = await context.db
    .select()
    .from(s.payments)
    .where(eq(s.payments.orderId, f.order.id));
  return { order, events, payments };
}
async function koreanDay(offset = 0) {
  const result = await pool().query<{ day: string }>(
    "SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul')::date + $1::int)::text AS day",
    [offset],
  );
  return result.rows[0]!.day;
}

describe('Jira 42 주문 목록·상세·상태 이력 실제 인증·DB 조회', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness();
    context.app.useLogger(false);
  }, 30000);
  beforeEach(async () => {
    // helper가 연결 대상을 확인한 이 suite 전용 일회용 DB에서만 초기화한다.
    await pool().query(
      'TRUNCATE users, service_clients, rate_limit_counters, login_attempts CASCADE',
    );
    await context.db
      .insert(s.policySettings)
      .values({ key: 'CALENDAR', value: { holidays: [] } })
      .onConflictDoUpdate({
        target: s.policySettings.key,
        set: { value: { holidays: [] } },
      });
  });
  afterAll(async () => {
    await context?.close();
  });

  it('고객 목록은 본인 주문만 요약하고 최신순·안정적인 페이지를 제공한다', async () => {
    const customer = await registerAndLogin(context);
    const first = await fixture(customer);
    const second = await fixture(customer);
    await fixture();
    const tied = new Date('2026-10-22T00:00:00Z');
    await context.db
      .update(s.orders)
      .set({ createdAt: tied })
      .where(eq(s.orders.customerId, customer.user.id));
    const one = orderListResponseSchema.parse(
      (await get('?size=1', customer.authorization).expect(200)).body,
    );
    const two = orderListResponseSchema.parse(
      (await get('?size=1&page=2', customer.authorization).expect(200)).body,
    );
    expect(one).toMatchObject({ page: 1, size: 1, total: 2 });
    expect(two.total).toBe(2);
    expect(one.items.map((r) => r.orderNo)).toEqual([second.order.orderNo]);
    expect(two.items.map((r) => r.orderNo)).toEqual([first.order.orderNo]);
    expect(one.items[0]).toMatchObject({
      itemsCount: 2,
      chargeAmount: 29700,
      currency: 'KRW',
      status: 'RECEIVED',
      paymentStatus: 'UNPAID',
    });
    expect(one.items[0]).not.toHaveProperty('items');
    expect(one.items[0]).not.toHaveProperty('customer');
    expect(
      orderListResponseSchema.parse(
        (await get('?page=3&size=1', customer.authorization).expect(200)).body,
      ).items,
    ).toEqual([]);
  });

  it('목록 요약에 첫 파일 이름·수량 합계·예상 납기를 주고, 출고하면 출고 시각으로 바꾼다 (S15P31D110-286)', async () => {
    const f = await fixture();
    // 금요일 09:00 KST 주문 + 리드타임 5영업일 → 다음 주 금요일. 휴일 하루가 끼면 그다음 월요일
    await context.db
      .update(s.orders)
      .set({ createdAt: new Date('2026-11-06T00:00:00Z') })
      .where(eq(s.orders.id, f.order.id));
    const first = orderListResponseSchema.parse(
      (await get('', f.customer.authorization).expect(200)).body,
    ).items[0];
    expect(first).toMatchObject({
      firstFileName: 'fixture-0.stl',
      totalQuantity: 20,
      expectedDueDate: '2026-11-13',
      shippedAt: null,
    });
    // 견적 목록 요약에는 그 견적으로 한 주문 번호
    const quotes = quoteListResponseSchema.parse(
      (
        await request(context.app.getHttpServer())
          .get('/api/v1/quotes')
          .set('Authorization', f.customer.authorization)
          .expect(200)
      ).body,
    );
    expect(quotes.items.map((q) => [q.quoteNo, q.orderNo])).toEqual([
      [f.quote.command.quoteNo, f.order.orderNo],
    ]);
    await context.db
      .update(s.policySettings)
      .set({ value: { holidays: ['2026-11-11'] } })
      .where(eq(s.policySettings.key, 'CALENDAR'));
    expect(
      orderListResponseSchema.parse(
        (await get('', f.customer.authorization).expect(200)).body,
      ).items[0],
    ).toMatchObject({ expectedDueDate: '2026-11-16' });

    const shippedAt = new Date('2026-11-12T03:00:00Z');
    await context.db
      .update(s.orders)
      .set({ status: 'SHIPPED', statusOccurredAt: shippedAt })
      .where(eq(s.orders.id, f.order.id));
    expect(
      orderListResponseSchema.parse(
        (await get('', f.customer.authorization).expect(200)).body,
      ).items[0],
    ).toMatchObject({
      expectedDueDate: null,
      shippedAt: shippedAt.toISOString(),
    });
  });

  it('입금 기한은 주문 때 3영업일로 저장하고, 미입금 주문만 기한 다음 날부터 기한 지남으로 준다', async () => {
    const staff = await registerAndLogin(context, 'OPERATOR');
    const f = await fixture();
    // 이 suite의 달력은 휴일 없음 → 주문일(KST) 다음 영업일부터 3영업일째
    const due = paymentDueDate(await koreanDay(), []);
    expect(f.created.paymentDueDate).toBe(due);
    const [stored] = (
      await pool().query<{ due: string }>(
        'SELECT payment_due_date::text AS due FROM orders WHERE id = $1',
        [f.order.id],
      )
    ).rows;
    expect(stored?.due).toBe(due);

    const listed = async (authorization: string) =>
      orderListResponseSchema
        .parse((await get('', authorization).expect(200)).body)
        .items.find((r) => r.orderNo === f.order.orderNo);
    const detail = async (authorization: string) =>
      orderDetailResponseSchema.parse(
        (await get(`/${f.order.orderNo}`, authorization).expect(200)).body,
      );
    const views = async () => [
      await listed(f.customer.authorization),
      await detail(f.customer.authorization),
      await listed(staff.authorization),
      await detail(staff.authorization),
    ];
    for (const view of await views())
      expect(view).toMatchObject({
        paymentDueDate: due,
        paymentOverdue: false,
      });

    // 달력이 바뀌어도 저장한 기한은 그대로다
    await context.db
      .update(s.policySettings)
      .set({ value: { holidays: [await koreanDay(1), await koreanDay(2)] } })
      .where(eq(s.policySettings.key, 'CALENDAR'));
    expect(await detail(f.customer.authorization)).toMatchObject({
      paymentDueDate: due,
    });

    const setDue = (day: string) =>
      pool().query('UPDATE orders SET payment_due_date = $1 WHERE id = $2', [
        day,
        f.order.id,
      ]);
    // 기한 당일(23:59:59 KST)까지는 지나지 않았다
    await setDue(await koreanDay());
    for (const view of await views())
      expect(view).toMatchObject({ paymentOverdue: false });
    const yesterday = await koreanDay(-1);
    await setDue(yesterday);
    for (const view of await views())
      expect(view).toMatchObject({
        paymentDueDate: yesterday,
        paymentOverdue: true,
      });

    // 입금을 확인하면 기한이 지났어도 표시하지 않는다. MES 응답에는 입금 기한이 없다
    await queue(f, staff);
    for (const view of await views())
      expect(view).toMatchObject({
        paymentStatus: 'PAID',
        paymentDueDate: yesterday,
        paymentOverdue: false,
      });
    const mes = await service();
    const production = (
      await get(`/${f.order.orderNo}`, mes.authorization).expect(200)
    ).body as Record<string, unknown>;
    expect(production).not.toHaveProperty('paymentDueDate');
    expect(production).not.toHaveProperty('paymentOverdue');
  });

  it('주문 생성은 그때의 달력 휴일을 빼고 입금 기한을 정한다', async () => {
    const today = await koreanDay();
    const holidays = [
      await koreanDay(1),
      await koreanDay(2),
      await koreanDay(3),
    ];
    await context.db
      .update(s.policySettings)
      .set({ value: { holidays } })
      .where(eq(s.policySettings.key, 'CALENDAR'));
    const f = await fixture();
    expect(f.created.paymentDueDate).toBe(paymentDueDate(today, holidays));
    expect(f.created.paymentDueDate).not.toBe(paymentDueDate(today, []));
  });

  it('취소·반려된 미입금 주문은 기한이 지나도 기한 지남이 아니고, 기한이 저장되지 않은 옛 주문은 조회 때 같은 규칙으로 계산한다', async () => {
    const cancelled = await fixture();
    const legacy = await fixture();
    const yesterday = await koreanDay(-1);
    await pool().query(
      "UPDATE orders SET payment_due_date = $1, status = 'CANCELLED' WHERE id = $2",
      [yesterday, cancelled.order.id],
    );
    expect(
      orderDetailResponseSchema.parse(
        (
          await get(
            `/${cancelled.order.orderNo}`,
            cancelled.customer.authorization,
          ).expect(200)
        ).body,
      ),
    ).toMatchObject({
      paymentStatus: 'UNPAID',
      paymentDueDate: yesterday,
      paymentOverdue: false,
    });
    await pool().query("UPDATE orders SET status = 'REJECTED' WHERE id = $1", [
      cancelled.order.id,
    ]);
    expect(
      orderListResponseSchema.parse(
        (await get('', cancelled.customer.authorization).expect(200)).body,
      ).items[0],
    ).toMatchObject({ paymentOverdue: false });

    // 칸이 생기기 전 주문: 2026-10-02(금) 09:00 KST 주문, 10-05(월) 휴일 → 10-08(목)
    await context.db
      .update(s.policySettings)
      .set({ value: { holidays: ['2026-10-05'] } })
      .where(eq(s.policySettings.key, 'CALENDAR'));
    await pool().query(
      'UPDATE orders SET payment_due_date = NULL, created_at = $1 WHERE id = $2',
      ['2026-10-02T00:00:00Z', legacy.order.id],
    );
    const expected = { paymentDueDate: '2026-10-08', paymentOverdue: true };
    expect(
      orderDetailResponseSchema.parse(
        (
          await get(
            `/${legacy.order.orderNo}`,
            legacy.customer.authorization,
          ).expect(200)
        ).body,
      ),
    ).toMatchObject(expected);
    expect(
      orderListResponseSchema.parse(
        (await get('', legacy.customer.authorization).expect(200)).body,
      ).items[0],
    ).toMatchObject(expected);
  });

  it('회원·직원은 품목 파일 이름으로도 찾고, MES는 파일 이름으로 찾지 못한다 (S15P31D110-286)', async () => {
    const customer = await registerAndLogin(context);
    const f = await fixture(customer);
    const other = await fixture(customer);
    await context.db
      .update(s.uploadedFiles)
      .set({ originalName: '아기 고양이 피규어.STL' })
      .where(eq(s.uploadedFiles.id, f.quote.files[0]!.id));
    const found = (authorization: string) =>
      get(`?q=${encodeURIComponent('고양이 피규어.stl')}`, authorization);
    expect(
      orderListResponseSchema
        .parse((await found(customer.authorization).expect(200)).body)
        .items.map((r) => r.orderNo),
    ).toEqual([f.order.orderNo]);
    const staff = await registerAndLogin(context, 'OPERATOR');
    expect(
      orderListResponseSchema
        .parse((await found(staff.authorization).expect(200)).body)
        .items.map((r) => r.orderNo),
    ).toEqual([f.order.orderNo]);
    expect(other.order.orderNo).not.toBe(f.order.orderNo);

    await queue(f, staff);
    const mes = await service();
    expect(
      orderListResponseSchema.parse(
        (await found(mes.authorization).expect(200)).body,
      ).items,
    ).toEqual([]);
    const listed = orderListResponseSchema.parse(
      (await get('', mes.authorization).expect(200)).body,
    ).items[0];
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty('firstFileName');
    expect(listed).not.toHaveProperty('expectedDueDate');
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s 기본은 오늘 이후 납기·미입력의 미종료 주문, 과거 납기는 별도 조회',
    async (role) => {
      const staff = await registerAndLogin(context, role);
      const customer = await registerAndLogin(context);
      const tomorrow = await fixture(customer, await koreanDay(1));
      const past = await fixture(customer, await koreanDay(-1));
      const undated = await fixture(customer);
      // 5차 QA부터 비우고 주문하면 날짜를 저장한다. 미입력은 그 전에 만든 주문이다
      await context.db
        .update(s.quoteRevisions)
        .set({ requestedDueDate: null })
        .where(eq(s.quoteRevisions.id, undated.order.quoteRevisionId));
      const today = await fixture(customer, await koreanDay());
      const ended = await fixture(customer, await koreanDay());
      await context.db
        .update(s.orders)
        .set({ status: 'SHIPPED' })
        .where(eq(s.orders.id, ended.order.id));
      const result = orderListResponseSchema.parse(
        (await get('', staff.authorization).expect(200)).body,
      );
      expect(result.items.map((r) => r.orderNo)).toEqual([
        today.order.orderNo,
        tomorrow.order.orderNo,
        undated.order.orderNo,
      ]);
      expect(result.items[0]?.requestedDueDate).toBe(await koreanDay());
      expect(
        orderListResponseSchema
          .parse(
            (await get('?due=OVERDUE', staff.authorization).expect(200)).body,
          )
          .items.map((r) => r.orderNo),
      ).toEqual([past.order.orderNo]);
      expect(
        orderListResponseSchema
          .parse(
            (await get('?due=UNSPECIFIED', staff.authorization).expect(200))
              .body,
          )
          .items.map((r) => r.orderNo),
      ).toEqual([undated.order.orderNo]);
      expect(
        orderListResponseSchema.parse(
          (await get('?status=ALL&due=ALL', staff.authorization).expect(200))
            .body,
        ).total,
      ).toBe(5);
      expect(
        orderListResponseSchema
          .parse(
            (await get('?status=SHIPPED', staff.authorization).expect(200))
              .body,
          )
          .items.map((r) => r.orderNo),
      ).toEqual([ended.order.orderNo]);
    },
  );

  it('희망 납기가 같으면 먼저 접수된 주문을 앞에 표시하고 고객은 지난·종료 주문도 조회한다', async () => {
    const staff = await registerAndLogin(context, 'OPERATOR');
    const customer = await registerAndLogin(context);
    const first = await fixture(customer, await koreanDay());
    const second = await fixture(customer, await koreanDay());
    await context.db
      .update(s.orders)
      .set({ createdAt: new Date('2026-10-21T00:00:00Z') })
      .where(eq(s.orders.id, first.order.id));
    expect(
      orderListResponseSchema
        .parse((await get('', staff.authorization).expect(200)).body)
        .items.map((r) => r.orderNo),
    ).toEqual([first.order.orderNo, second.order.orderNo]);
    await context.db
      .update(s.orders)
      .set({ status: 'CANCELLED' })
      .where(eq(s.orders.id, first.order.id));
    expect(
      orderListResponseSchema.parse(
        (await get('', customer.authorization).expect(200)).body,
      ).total,
    ).toBe(2);
  });

  it('기간은 주문 createdAt의 KST 양 끝 날짜를 포함하며 단독 날짜 조건도 지원한다', async () => {
    const customer = await registerAndLogin(context);
    const instants = [
      '2026-10-21T14:59:59.999Z',
      '2026-10-21T15:00:00.000Z',
      '2026-10-22T14:59:59.999Z',
      '2026-10-22T15:00:00.000Z',
    ];
    const rows = [];
    for (const instant of instants) {
      const f = await fixture(customer);
      await context.db
        .update(s.orders)
        .set({ createdAt: new Date(instant) })
        .where(eq(s.orders.id, f.order.id));
      rows.push(f);
    }
    const result = orderListResponseSchema.parse(
      (
        await get(
          '?from=2026-10-22&to=2026-10-22',
          customer.authorization,
        ).expect(200)
      ).body,
    );
    expect(result.items.map((r) => r.orderNo)).toEqual([
      rows[2]!.order.orderNo,
      rows[1]!.order.orderNo,
    ]);
    expect(
      orderListResponseSchema.parse(
        (await get('?from=2026-10-22', customer.authorization).expect(200))
          .body,
      ).total,
    ).toBe(3);
    expect(
      orderListResponseSchema.parse(
        (await get('?to=2026-10-22', customer.authorization).expect(200)).body,
      ).total,
    ).toBe(3);
  });

  it('주문·품목 번호는 대소문자 무시 부분 검색하고 SQL 와일드카드·문자열은 확장하지 않는다', async () => {
    const f = await fixture();
    await fixture(f.customer);
    const byItem = orderListResponseSchema.parse(
      (
        await get(
          `?q=${encodeURIComponent(f.order.orderNo.toLowerCase() + '-03')}`,
          f.customer.authorization,
        ).expect(200)
      ).body,
    );
    expect(byItem.items.map((r) => r.orderNo)).toEqual([f.order.orderNo]);
    expect(byItem.total).toBe(1);
    // 품목 파일 이름 검색은 아래 S15P31D110-286 시험에서 본다
    for (const q of ['%', '_', "' OR 1=1 --"])
      expect(
        orderListResponseSchema.parse(
          (
            await get(
              `?q=${encodeURIComponent(q)}`,
              f.customer.authorization,
            ).expect(200)
          ).body,
        ).total,
      ).toBe(0);
    expect(
      orderListResponseSchema.parse(
        (await get('?q=%20%20', f.customer.authorization).expect(200)).body,
      ).total,
    ).toBe(2);
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s는 동명이인과 관계없이 정규화한 이메일 접두어로 검색하고 다른 필터와 함께 적용한다',
    async (role) => {
      const staff = await registerAndLogin(context, role);
      const first = await fixture();
      const second = await fixture(first.customer);
      const other = await fixture();
      const email = 'buyer+first_01@example.invalid';
      await context.db
        .update(s.users)
        .set({ name: '홍길동', email })
        .where(eq(s.users.id, first.customer.user.id));
      await context.db
        .update(s.users)
        .set({ name: '홍길동', email: 'buyer+firsta01@example.invalid' })
        .where(eq(s.users.id, other.customer.user.id));
      const query = `?email=${encodeURIComponent('  ' + email.toUpperCase() + '  ')}`;
      const filtered = orderListResponseSchema.parse(
        (await get(query, staff.authorization).expect(200)).body,
      );
      expect(filtered.items.map((item) => item.orderNo)).toEqual([
        first.order.orderNo,
        second.order.orderNo,
      ]);
      expect(filtered.total).toBe(2);
      expect(filtered.items[0]).not.toHaveProperty('customer');
      expect(JSON.stringify(filtered)).not.toContain(email);
      const page = orderListResponseSchema.parse(
        (await get(query + '&page=2&size=1', staff.authorization).expect(200))
          .body,
      );
      expect(page.total).toBe(2);
      expect(page.items.map((item) => item.orderNo)).toEqual([
        second.order.orderNo,
      ]);
      const byNumber = orderListResponseSchema.parse(
        (
          await get(
            query + `&q=${encodeURIComponent(first.order.orderNo)}`,
            staff.authorization,
          ).expect(200)
        ).body,
      );
      expect(byNumber.items.map((item) => item.orderNo)).toEqual([
        first.order.orderNo,
      ]);
      for (const extra of [
        `&q=${other.order.orderNo}`,
        '&paymentStatus=PAID',
        '&from=2999-01-01',
      ])
        expect(
          orderListResponseSchema.parse(
            (await get(query + extra, staff.authorization).expect(200)).body,
          ).total,
        ).toBe(0);
      for (const input of [
        'missing@example.invalid',
        'first_01@example.invalid',
      ])
        expect(
          orderListResponseSchema.parse(
            (
              await get(
                `?email=${encodeURIComponent(input)}`,
                staff.authorization,
              ).expect(200)
            ).body,
          ),
        ).toMatchObject({ items: [], total: 0 });
      expect(
        orderListResponseSchema.parse(
          (
            await get(
              `?q=${encodeURIComponent('홍길동')}`,
              staff.authorization,
            ).expect(200)
          ).body,
        ).total,
      ).toBe(0);
      await context.db
        .update(s.orders)
        .set({ status: 'CANCELLED' })
        .where(eq(s.orders.id, second.order.id));
      await pool().query(
        'UPDATE quote_revisions SET requested_due_date=$1::date WHERE id=$2',
        [await koreanDay(-1), second.quote.revision.id],
      );
      expect(
        orderListResponseSchema.parse(
          (await get(query, staff.authorization).expect(200)).body,
        ).total,
      ).toBe(1);
      expect(
        orderListResponseSchema.parse(
          (
            await get(
              query + '&status=ALL&due=ALL',
              staff.authorization,
            ).expect(200)
          ).body,
        ).total,
      ).toBe(2);
    },
  );

  it('입력 접두어 a → ap → appr 순서로 이메일이 시작하는 주문만 좁혀진다', async () => {
    const staff = await registerAndLogin(context, 'OPERATOR');
    const words = ['a', 'apple', 'appreciate', 'b'];
    const ordersByWord = new Map<string, string>();
    for (const word of words) {
      const f = await fixture();
      await context.db
        .update(s.users)
        .set({ email: `${word}@example.invalid` })
        .where(eq(s.users.id, f.customer.user.id));
      ordersByWord.set(word, f.order.orderNo);
    }
    for (const [prefix, matches] of [
      ['a', ['a', 'apple', 'appreciate']],
      ['ap', ['apple', 'appreciate']],
      ['appr', ['appreciate']],
      ['  APPLE@EXAMPLE.  ', ['apple']],
      ['b', ['b']],
      ['ppl', []],
      ['missing', []],
    ] as const) {
      const result = orderListResponseSchema.parse(
        (
          await get(
            `?email=${encodeURIComponent(prefix)}`,
            staff.authorization,
          ).expect(200)
        ).body,
      );
      expect(result.items.map((row) => row.orderNo)).toEqual(
        matches.map((word) => ordersByWord.get(word)),
      );
      expect(result.total).toBe(matches.length);
    }
    const page = orderListResponseSchema.parse(
      (await get('?email=ap&page=2&size=1', staff.authorization).expect(200))
        .body,
    );
    expect(page.total).toBe(2);
    expect(page.items.map((row) => row.orderNo)).toEqual([
      ordersByWord.get('appreciate'),
    ]);
  });

  it('접두어의 LIKE 메타 문자 %, _, !와 역슬래시는 검색 범위를 확장하지 않는다', async () => {
    const staff = await registerAndLogin(context, 'OPERATOR');
    const records = [];
    // DB 스키마가 허용하는 문자열로 LIKE 이스케이프를 검증한다. 가입 형식 정책을 넓히지 않는다.
    for (const email of [
      'buyer_01@example.invalid',
      'buyera01@example.invalid',
      'buyer!01@example.invalid',
      'buyer%01@example.invalid',
    ]) {
      const f = await fixture();
      await context.db
        .update(s.users)
        .set({ email })
        .where(eq(s.users.id, f.customer.user.id));
      records.push(f.order.orderNo);
    }
    for (const [prefix, index] of [
      ['buyer_', 0],
      ['buyer!', 2],
      ['buyer%', 3],
    ] as const) {
      const result = orderListResponseSchema.parse(
        (
          await get(
            `?email=${encodeURIComponent(prefix)}`,
            staff.authorization,
          ).expect(200)
        ).body,
      );
      expect(result.items.map((row) => row.orderNo)).toEqual([records[index]]);
      expect(result.total).toBe(1);
    }
    for (const prefix of ['%', '_', '!', '\\', 'buyer\\', "'OR1=1--"])
      expect(
        orderListResponseSchema.parse(
          (
            await get(
              `?email=${encodeURIComponent(prefix)}`,
              staff.authorization,
            ).expect(200)
          ).body,
        ),
      ).toMatchObject({ items: [], total: 0 });
  });

  it('고객과 MES는 존재하는 이메일·미완성 접두어·없는 이메일 모두 검색할 수 없다', async () => {
    const f = await fixture();
    const client = await service();
    for (const authorization of [
      f.customer.authorization,
      client.authorization,
    ])
      for (const email of [f.customer.user.email, 'a', '%', 'missing'])
        expectError(
          await get(`?email=${encodeURIComponent(email)}`, authorization),
          403,
          'FORBIDDEN',
        );
    expectError(
      await get(`?email=${encodeURIComponent(f.customer.user.email)}`),
      401,
      'LOGIN_REQUIRED',
    );
  });

  it('빈 접두어·내부 공백·길이 초과·중복 매개변수는 조회 범위를 넓히지 않고 거절한다', async () => {
    const staff = await registerAndLogin(context, 'OPERATOR');
    await fixture();
    for (const query of [
      '?email=',
      '?email=%20%20',
      '?email=buy%20er',
      '?email=buy%0Aer',
      `?email=${'a'.repeat(240)}%40example.invalid`,
      '?email=first%40example.invalid&email=second%40example.invalid',
    ])
      expectError(
        await get(query, staff.authorization),
        400,
        'VALIDATION_FAILED',
      );
  });

  it('상태와 결제 상태 필터를 함께 적용한다', async () => {
    const f = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    await queue(f, staff);
    expect(
      orderListResponseSchema.parse(
        (
          await get(
            '?status=QUEUED&paymentStatus=PAID',
            f.customer.authorization,
          ).expect(200)
        ).body,
      ).total,
    ).toBe(1);
    expect(
      orderListResponseSchema.parse(
        (
          await get(
            '?status=QUEUED&paymentStatus=UNPAID',
            f.customer.authorization,
          ).expect(200)
        ).body,
      ).total,
    ).toBe(0);
  });

  it('환불 대기 화면은 상태·납기 기본 필터를 해제하여 취소·과거 납기 주문도 조회한다', async () => {
    const f = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    // 취소/환불 쓰기 API 대신 조회에 필요한 저장 상태만 준비한다.
    await context.db
      .update(s.orders)
      .set({ status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' })
      .where(eq(s.orders.id, f.order.id));
    await context.db
      .update(s.quoteRevisions)
      .set({ requestedDueDate: new Date('2020-01-01T00:00:00Z') })
      .where(eq(s.quoteRevisions.id, f.quote.revision.id));
    const before = await state(f);
    const result = orderListResponseSchema.parse(
      (
        await get(
          '?status=ALL&due=ALL&paymentStatus=REFUND_REQUESTED',
          staff.authorization,
        ).expect(200)
      ).body,
    );
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      orderNo: f.order.orderNo,
      status: 'CANCELLED',
      paymentStatus: 'REFUND_REQUESTED',
      requestedDueDate: '2020-01-01',
    });
    const filtered = orderListResponseSchema.parse(
      (
        await get(
          '?paymentStatus=REFUND_REQUESTED',
          staff.authorization,
        ).expect(200)
      ).body,
    );
    expect(filtered.total).toBe(0);
    expect(await state(f)).toEqual(before);
  });

  it.each([
    '?page=0',
    '?size=101',
    '?page=1&page=2',
    '?from=2026-02-29',
    '?from=2026-10-23&to=2026-10-22',
    '?status=INVALID',
    '?due=PAST',
    '?paymentStatus=UNKNOWN',
    '?page=9007199254740991&size=100',
  ])('조회 조건 오류는 공통 400이다: %s', async (query) => {
    const customer = await registerAndLogin(context);
    expectError(
      await get(query, customer.authorization),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('상세는 구매 스냅샷·정수 금액·mm 제작 지시를 제공하고 고객정보는 직원에게만 공개한다', async () => {
    const f = await fixture(undefined, '2026-12-31');
    const staff = await registerAndLogin(context, 'OPERATOR');
    await context.db
      .update(s.users)
      .set({
        name: '테스트 고객',
        phone: '010-0000-0000',
      })
      .where(eq(s.users.id, f.customer.user.id));
    await context.db
      .update(s.quoteItems)
      .set({ quantity: 500 })
      .where(eq(s.quoteItems.quoteId, f.quote.quote.id));
    await context.db
      .update(s.quotes)
      .set({ requestedDueDate: new Date('2027-01-01T00:00:00Z') })
      .where(eq(s.quotes.id, f.quote.quote.id));
    const before = await state(f);
    const own = orderDetailResponseSchema.parse(
      (await get(`/${f.order.orderNo}`, f.customer.authorization).expect(200))
        .body,
    );
    expect(own).toMatchObject({
      orderNo: f.order.orderNo,
      total: 27000,
      vat: 2700,
      chargeAmount: 29700,
      unit: 'MM',
      requestedDueDate: '2026-12-31',
      quote: { quoteNo: f.quote.quote.quoteNo, revisionNo: 1 },
    });
    expect(own.items.map((i) => i.quantity)).toEqual([10, 10]);
    expect(own.items[0]).toMatchObject({
      layerHeightMm: 0.1,
      requestedDueDate: '2026-12-31',
    });
    expect(own).not.toHaveProperty('customer');
    const employee = orderDetailResponseSchema.parse(
      (await get(`/${f.order.orderNo}`, staff.authorization).expect(200)).body,
    );
    expect(employee).toMatchObject({
      customer: {
        publicId: f.customer.user.publicId,
        name: '테스트 고객',
        email: f.customer.user.email,
        phone: '010-0000-0000',
      },
    });
    for (const secret of [
      f.order.id,
      f.order.customerId,
      f.order.quoteRevisionId,
      f.quote.files[0]!.id,
      f.quote.files[0]!.storageKey,
    ])
      expect(JSON.stringify(employee)).not.toContain(secret);
    expect(await state(f)).toEqual(before);
  });

  it('받는 분·배송지는 고객·직원 상세에만 주고, 진행 알림을 끈 주문은 출력 시작 메일을 만들지 않는다 (S15P31D110-287)', async () => {
    const f = await fixture();
    const plain = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    const agreedAt = new Date('2026-11-07T01:00:00.000Z');
    await context.db
      .update(s.orders)
      .set({
        recipientName: '홍길동',
        recipientPhone: '01012345678',
        shippingPostalCode: '06236',
        shippingAddress1: '서울 강남구 테헤란로 212',
        shippingPrivacyAgreedAt: agreedAt,
        statusNotifications: false,
      })
      .where(eq(s.orders.id, f.order.id));
    const expected = {
      shipping: {
        recipientName: '홍길동',
        phone: '01012345678',
        postalCode: '06236',
        address1: '서울 강남구 테헤란로 212',
        address2: null,
        note: null,
      },
      consents: {
        shippingPrivacyAgreedAt: agreedAt.toISOString(),
        statusNotifications: false,
      },
    };
    for (const login of [f.customer, staff])
      expect(
        orderDetailResponseSchema.parse(
          (await get(`/${f.order.orderNo}`, login.authorization).expect(200))
            .body,
        ),
      ).toMatchObject(expected);
    expect(
      orderDetailResponseSchema.parse(
        (
          await get(
            `/${plain.order.orderNo}`,
            plain.customer.authorization,
          ).expect(200)
        ).body,
      ),
    ).toMatchObject({
      shipping: null,
      consents: { shippingPrivacyAgreedAt: null, statusNotifications: true },
    });

    const printed = async (target: Awaited<ReturnType<typeof fixture>>) => {
      await queue(target, staff);
      await request(context.app.getHttpServer())
        .post(`${base}/${target.order.orderNo}/status-events`)
        .set('Authorization', staff.authorization)
        .send({ toStatus: 'PRINTING' })
        .expect(201);
      return (
        await context.db
          .select({ template: s.notifications.template })
          .from(s.notifications)
          .where(eq(s.notifications.orderId, target.order.id))
      ).map((n) => n.template);
    };
    const muted = await printed(f);
    expect(muted).not.toContain('ORDER_PRINTING');
    // 결제 확인 같은 거래 안내는 그대로 보낸다
    expect(muted).toContain('PAYMENT_CONFIRMED');
    expect(await printed(plain)).toContain('ORDER_PRINTING');

    // MES 상세에는 개인정보가 없다
    const mes = await service();
    const production = (
      await get(`/${f.order.orderNo}`, mes.authorization).expect(200)
    ).body as Record<string, unknown>;
    expect(production).not.toHaveProperty('shipping');
    expect(production).not.toHaveProperty('consents');
    expect(JSON.stringify(production)).not.toContain('홍길동');
  });

  it('고객은 타인 주문·이력을 존재하지 않는 주문과 같은 404로 받고 잘못된 페이지로 존재를 추론할 수 없다', async () => {
    const f = await fixture();
    const other = await registerAndLogin(context);
    for (const path of [
      `/${f.order.orderNo}`,
      `/${f.order.orderNo}/status-events?size=0`,
      '/ORD-000000-9999',
    ])
      expectError(await get(path, other.authorization), 404, 'NOT_FOUND');
    expectError(
      await get(
        `/${f.order.orderNo}/status-events?size=0`,
        f.customer.authorization,
      ),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('조회도 누락·위조·만료 토큰과 비활성·폐기 토큰을 거절한다', async () => {
    const f = await fixture();
    for (const path of [
      '',
      `/${f.order.orderNo}`,
      `/${f.order.orderNo}/status-events`,
    ]) {
      expectError(await get(path), 401, 'LOGIN_REQUIRED');
      expectError(await get(path, 'Bearer invalid'), 401, 'UNAUTHORIZED');
    }
    const expired = await context.jwt.signAsync(
      { sub: f.customer.user.publicId, tv: 0 },
      { expiresIn: -1 },
    );
    expectError(await get('', `Bearer ${expired}`), 401, 'UNAUTHORIZED');
    await context.db
      .update(s.users)
      .set({ tokenVersion: 1 })
      .where(eq(s.users.id, f.customer.user.id));
    expectError(await get('', f.customer.authorization), 401, 'UNAUTHORIZED');
  });

  it('상태 이력은 기록 순서대로 페이징하고 중복·지연 미반영 이력도 포함한다', async () => {
    const f = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    await review(f, staff);
    await request(context.app.getHttpServer())
      .post(`${base}/${f.order.orderNo}/status-events`)
      .set('Authorization', staff.authorization)
      .send({ toStatus: 'REVIEWING' })
      .expect(200);
    await context.db.insert(s.orderStatusEvents).values({
      id: uuidv7(),
      orderId: f.order.id,
      seq: 4,
      fromStatus: 'REVIEWING',
      toStatus: 'PRINTING',
      applied: false,
      notAppliedReason: 'LATE',
      actorType: 'EXTERNAL',
      source: 'MES',
      occurredAt: new Date('2026-01-01T00:00:00Z'),
      reason: '지연 이벤트',
    });
    const first = orderEventsResponseSchema.parse(
      (
        await get(
          `/${f.order.orderNo}/status-events?size=2`,
          f.customer.authorization,
        ).expect(200)
      ).body,
    );
    const second = orderEventsResponseSchema.parse(
      (
        await get(
          `/${f.order.orderNo}/status-events?size=2&page=2`,
          f.customer.authorization,
        ).expect(200)
      ).body,
    );
    expect(first.total).toBe(4);
    expect(first.items.map((e) => e.seq)).toEqual([1, 2]);
    expect(second.items.map((e) => e.seq)).toEqual([3, 4]);
    expect(second.items[0]).toMatchObject({
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });
    expect(second.items[1]).toMatchObject({
      applied: false,
      notAppliedReason: 'LATE',
    });
    const serialized = JSON.stringify(second);
    expect(serialized).not.toContain(staff.user.id);
    expect(serialized).not.toContain(f.order.id);
  });

  it('재제작 청구는 성공한 REMAKE 결제만 합산하고 마지막 적용 고객귀책 납기를 표시한다', async () => {
    const f = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    await context.db
      .update(s.orders)
      .set({ remakeCount: 2, remakeChargeKrw: 30000, remakeChargeVatKrw: 3000 })
      .where(eq(s.orders.id, f.order.id));
    for (const row of [
      {
        kind: 'PAYMENT',
        purpose: 'REMAKE',
        status: 'SUCCEEDED',
        amountKrw: 10000,
      },
      {
        kind: 'PAYMENT',
        purpose: 'REMAKE',
        status: 'FAILED',
        amountKrw: 50000,
      },
      {
        kind: 'PAYMENT',
        purpose: 'ORDER',
        status: 'SUCCEEDED',
        amountKrw: 29700,
      },
    ] as const)
      await context.db.insert(s.payments).values({
        id: uuidv7(),
        orderId: f.order.id,
        ...row,
        occurredAt: new Date(),
      });
    await context.db.insert(s.orderStatusEvents).values({
      id: uuidv7(),
      orderId: f.order.id,
      seq: 2,
      fromStatus: 'PRINTING',
      toStatus: 'QUEUED',
      applied: true,
      isRollback: true,
      fault: 'CUSTOMER',
      remakeChargeKrw: 30000,
      remakeDueDate: new Date('2026-11-03T00:00:00Z'),
      actorType: 'OPERATOR',
      actorUserId: staff.user.id,
      source: 'WEB',
      occurredAt: new Date(),
    });
    expect(
      orderDetailResponseSchema.parse(
        (await get(`/${f.order.orderNo}`, f.customer.authorization).expect(200))
          .body,
      ),
    ).toMatchObject({
      remakeCharge: {
        totalKrw: 30000,
        vatKrw: 3000,
        paidKrw: 10000,
        pending: true,
        dueDate: '2026-11-03',
      },
    });
  });

  it('MES는 최초 제작 대기 이후 주문만 조회하고 취소 후에도 범위를 유지하며 사유·개인정보·가격은 받지 않는다', async () => {
    const f = await fixture(undefined, await koreanDay(-1));
    const unqueued = await fixture();
    const staff = await registerAndLogin(context, 'OPERATOR');
    const mes = await service();
    expectError(
      await get(`/${f.order.orderNo}`, mes.authorization),
      404,
      'NOT_FOUND',
    );
    await queue(f, staff);
    await context.db
      .update(s.orders)
      .set({ status: 'CANCELLED' })
      .where(eq(s.orders.id, f.order.id));
    await context.db.insert(s.orderStatusEvents).values({
      id: uuidv7(),
      orderId: f.order.id,
      seq: 4,
      fromStatus: 'QUEUED',
      toStatus: 'CANCELLED',
      applied: true,
      actorType: 'OPERATOR',
      actorUserId: staff.user.id,
      source: 'WEB',
      reason: '개인정보 포함 내부 사유',
      occurredAt: new Date(),
    });
    const list = orderListResponseSchema.parse(
      (await get('', mes.authorization).expect(200)).body,
    );
    expect(list.items.map((r) => r.orderNo)).toEqual([f.order.orderNo]);
    const detail = orderDetailResponseSchema.parse(
      (await get(`/${f.order.orderNo}`, mes.authorization).expect(200)).body,
    );
    expect(detail).toMatchObject({ status: 'CANCELLED', unit: 'MM' });
    const events = orderEventsResponseSchema.parse(
      (
        await get(
          `/${f.order.orderNo}/status-events`,
          mes.authorization,
        ).expect(200)
      ).body,
    );
    expect(events.items.map((e) => e.seq)).toEqual([3, 4]);
    expect(events.items.every((e) => e.reason === null)).toBe(true);
    const serialized = JSON.stringify({ list, detail, events });
    for (const forbidden of [
      'paymentStatus',
      'chargeAmount',
      'customer',
      'actorType',
      'actorUserId',
      'fileName',
      'fault',
      'totalKrw',
      '개인정보 포함 내부 사유',
      f.customer.user.email,
      staff.user.id,
      f.order.id,
    ])
      expect(serialized).not.toContain(forbidden);
    expectError(
      await get(
        `/${unqueued.order.orderNo}/status-events?size=0`,
        mes.authorization,
      ),
      404,
      'NOT_FOUND',
    );
    expectError(
      await get('?paymentStatus=PAID', mes.authorization),
      403,
      'FORBIDDEN',
    );
    expect(
      orderListResponseSchema.parse(
        (await get('?status=QUEUED', mes.authorization).expect(200)).body,
      ).total,
    ).toBe(0);
  });

  it('MES 쓰기 전용 scope·폐기 토큰은 조회할 수 없다', async () => {
    const writeOnly = await service(['PRODUCTION_EVENT_WRITE']);
    const revoked = await service();
    expectError(await get('', writeOnly.authorization), 403, 'FORBIDDEN');
    await context.db
      .update(s.serviceClients)
      .set({ revokedAt: new Date() })
      .where(eq(s.serviceClients.id, revoked.client.id));
    expectError(await get('', revoked.authorization), 401, 'UNAUTHORIZED');
  });

  it('정밀도를 잃는 금액을 유효한 청구액으로 반환하지 않는다', async () => {
    const f = await fixture();
    await pool().query('UPDATE orders SET total_krw = $1 WHERE id = $2', [
      '9007199254740992',
      f.order.id,
    ]);
    expectError(await get('', f.customer.authorization), 500, 'INTERNAL_ERROR');
    expectError(
      await get(`/${f.order.orderNo}`, f.customer.authorization),
      500,
      'INTERNAL_ERROR',
    );
  });

  it('조회 응답과 필터가 실제 OpenAPI에 등록되고 기존 쓰기 API와 공존한다', () => {
    const paths = buildOpenApiDocument(context.app).paths;
    expect(paths['/api/v1/orders']?.get?.responses['200']).toBeDefined();
    expect(
      paths['/api/v1/orders/{orderNo}']?.get?.responses['200'],
    ).toBeDefined();
    expect(
      paths['/api/v1/orders/{orderNo}/status-events']?.get?.responses['200'],
    ).toBeDefined();
    expect(paths['/api/v1/orders']?.post).toBeDefined();
    expect(paths['/api/v1/orders/{orderNo}/status-events']?.post).toBeDefined();
    expect(
      z
        .array(z.object({ name: z.string() }))
        .parse(paths['/api/v1/orders']?.get?.parameters)
        .map((p) => p.name),
    ).toEqual(
      expect.arrayContaining([
        'page',
        'size',
        'status',
        'paymentStatus',
        'from',
        'to',
        'q',
        'email',
        'due',
      ]),
    );
  });
});
