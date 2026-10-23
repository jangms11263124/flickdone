import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import request from 'supertest';
import { IdempotencyService } from '../src/common/idempotency.service';
import {
  buildOpenApiDocument,
  errorResponseSchema,
} from '../src/common/openapi';
import { PG_POOL } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { orderRefundResponseSchema } from '../src/orders/order-refund.schema';
import { orderPaymentHistoryResponseSchema } from '../src/orders/order-payment-history.schema';
import { accountChangePatch } from './support/order-account-change';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  registerAndLogin,
  transition,
} from './support/order-auth.fixture';
import type {
  AuthenticatedOrder,
  OrderAuthHarness,
} from './support/order-auth.fixture';

let context: OrderAuthHarness;
let pool: Pool;

const body = () => ({
  amountKrw: 29700,
  method: 'BANK_TRANSFER',
  refundedAt: '2026-10-23T02:30:00Z',
});
const url = (f: AuthenticatedOrder) =>
  `/api/v1/orders/${f.orderNo}/payments/refund-complete`;

async function fixture(
  status: 'CANCELLED' | 'REJECTED' = 'CANCELLED',
  role: 'OPERATOR' | 'ADMIN' = 'OPERATOR',
) {
  const f = await authenticatedOrder(context, 'REVIEWING', role);
  await request(context.app.getHttpServer())
    .post(`/api/v1/orders/${f.orderNo}/payments/confirm`)
    .set('Authorization', f.staff.authorization)
    .send({
      amountKrw: 29700,
      method: 'BANK_TRANSFER',
      paidAt: '2026-10-22T01:30:00Z',
    })
    .expect(201);
  await transition(context, f, f.staff.authorization).expect(201);
  await request(context.app.getHttpServer())
    .post(`/api/v1/orders/${f.orderNo}/status-events`)
    .set(
      'Authorization',
      status === 'CANCELLED' ? f.customer.authorization : f.staff.authorization,
    )
    .send({ toStatus: status, reason: '환불 통합 검증' })
    .expect(201);
  return f;
}

function send(
  f: AuthenticatedOrder,
  command: unknown,
  key?: string,
  authorization = f.staff.authorization,
) {
  const pending = request(context.app.getHttpServer())
    .post(url(f))
    .set('Authorization', authorization)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(command) ?? '');
  if (key !== undefined) pending.set('Idempotency-Key', key);
  return pending;
}

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}

async function state(f: AuthenticatedOrder) {
  const [order] = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, f.orderId));
  const payments = await context.db
    .select()
    .from(s.payments)
    .where(eq(s.payments.orderId, f.orderId))
    .orderBy(s.payments.id);
  const notifications = await context.db
    .select()
    .from(s.notifications)
    .where(eq(s.notifications.orderId, f.orderId))
    .orderBy(s.notifications.id);
  const events = await context.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, f.orderId))
    .orderBy(s.orderStatusEvents.seq);
  return { order, payments, notifications, events };
}

async function keyRows(f: AuthenticatedOrder, key: string) {
  return context.db
    .select()
    .from(s.idempotencyKeys)
    .where(
      and(
        eq(s.idempotencyKeys.scopeId, f.staff.user.id),
        eq(s.idempotencyKeys.key, key),
      ),
    );
}

describe('Jira 148 전액 수동 환불 — 실제 JWT·결제·취소·PostgreSQL', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness();
    context.app.useLogger(false);
    pool = context.app.get<Pool>(PG_POOL);
  }, 30000);
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });
  afterAll(async () => {
    await context?.close();
  });

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s 주문의 전액 환불은 주문·가격·상태 이력을 유지한다',
    async (status) => {
      const f = await fixture(
        status,
        status === 'REJECTED' ? 'ADMIN' : 'OPERATOR',
      );
      const before = await state(f);
      expect(before.order?.paymentStatus).toBe('REFUND_REQUESTED');
      const response = await send(f, {
        ...body(),
        method: '  BANK_TRANSFER  ',
        memo: '외부 환불 확인',
        kind: 'PAYMENT',
        purpose: 'REMAKE',
        provider: 'PG',
        confirmedBy: f.customer.user.id,
        paymentStatus: 'PAID',
        status: 'QUEUED',
      }).expect(201);
      const result = orderRefundResponseSchema.parse(response.body);
      expect(result).toMatchObject({
        orderNo: f.orderNo,
        status,
        paymentStatus: 'REFUNDED',
        currency: 'KRW',
        amountKrw: 29700,
        method: 'BANK_TRANSFER',
        refundedAt: '2026-10-23T02:30:00.000Z',
      });
      expect(result.confirmedAt).not.toBe(result.refundedAt);
      const after = await state(f);
      expect(after.order).toEqual({
        ...before.order,
        paymentStatus: 'REFUNDED',
        updatedAt: new Date(result.confirmedAt),
      });
      expect(after.events).toEqual(before.events);
      expect(after.payments).toHaveLength(2);
      expect(after.payments[0]).toEqual(before.payments[0]);
      const refund = after.payments.find((p) => p.kind === 'REFUND');
      expect(refund).toMatchObject({
        kind: 'REFUND',
        purpose: 'ORDER',
        provider: 'MANUAL',
        status: 'SUCCEEDED',
        amountKrw: 29700,
        currency: 'KRW',
        method: 'BANK_TRANSFER',
        memo: '외부 환불 확인',
        confirmedBy: f.staff.user.id,
        occurredAt: new Date(result.refundedAt),
        createdAt: new Date(result.confirmedAt),
      });
      expect(after.notifications).toHaveLength(before.notifications.length + 1);
      expect(
        after.notifications.find((n) => n.template === 'REFUND_COMPLETED'),
      ).toMatchObject({
        userId: f.customer.user.id,
        recipientEmail: f.customer.user.email,
        status: 'PENDING',
        dedupeKey: `PAYMENT:${refund?.id}`,
      });

      for (const login of [f.staff, f.customer]) {
        const history = await request(context.app.getHttpServer())
          .get(`/api/v1/orders/${f.orderNo}/payments`)
          .set('Authorization', login.authorization)
          .expect(200);
        const parsed = orderPaymentHistoryResponseSchema.parse(history.body);
        expect(parsed.total).toBe(2);
        expect(parsed.items[0]).toMatchObject({
          kind: 'REFUND',
          purpose: 'ORDER',
          amountKrw: 29700,
        });
        if (login === f.customer)
          expect(parsed.items[0]).not.toHaveProperty('memo');
        else expect(parsed.items[0]?.memo).toBe('외부 환불 확인');
      }
      const pending = await request(context.app.getHttpServer())
        .get('/api/v1/orders')
        .set('Authorization', f.staff.authorization)
        .query({ status: 'ALL', due: 'ALL', paymentStatus: 'REFUND_REQUESTED' })
        .expect(200);
      expect(JSON.stringify(pending.body)).not.toContain(f.orderNo);
      const finished = await request(context.app.getHttpServer())
        .get('/api/v1/orders')
        .set('Authorization', f.staff.authorization)
        .query({ status: 'ALL', due: 'ALL', paymentStatus: 'REFUNDED' })
        .expect(200);
      expect(JSON.stringify(finished.body)).toContain(f.orderNo);
    },
  );

  it.each([29699, 29701, 27000])(
    '실제 결제액과 다른 %i원은 거절하고 같은 키로 수정할 수 있다',
    async (amountKrw) => {
      const f = await fixture();
      const before = await state(f);
      const key = randomUUID();
      expectError(
        await send(f, { ...body(), amountKrw }, key),
        400,
        'PAYMENT_AMOUNT_MISMATCH',
      );
      expect(await state(f)).toEqual(before);
      expect(await keyRows(f, key)).toEqual([]);
      await send(f, body(), key).expect(201);
    },
  );

  it.each([
    [],
    {},
    { ...body(), amountKrw: 0 },
    { ...body(), amountKrw: -1 },
    { ...body(), amountKrw: 29700.5 },
    { ...body(), amountKrw: '29700' },
    { ...body(), amountKrw: Number.MAX_SAFE_INTEGER + 1 },
    { ...body(), amountKrw: null },
    { ...body(), method: '' },
    { ...body(), method: '   ' },
    { ...body(), method: 'X'.repeat(41) },
    { ...body(), method: null },
    { ...body(), refundedAt: 'not-a-date' },
    { ...body(), refundedAt: '2026-02-30T01:30:00Z' },
    { ...body(), refundedAt: '2026-10-23T02:30:00' },
    { ...body(), refundedAt: null },
    { ...body(), memo: 123 },
  ])(
    '잘못된 본문 %j는 환불을 저장하지 않고 형식 오류만 재생한다',
    async (command) => {
      const f = await fixture();
      const before = await state(f);
      const key = randomUUID();
      const first = await send(f, command, key);
      expectError(first, 400, 'VALIDATION_FAILED');
      const replay = await send(f, command, key);
      expect(replay.body).toEqual(first.body);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(await state(f)).toEqual(before);
      expectError(await send(f, body(), key), 409, 'IDEMPOTENCY_KEY_REUSED');
    },
  );

  it.each([null, false, 0, ''])(
    'JSON 원시값 %j는 멱등성 기록도 남기지 않는다',
    async (command) => {
      const f = await fixture();
      const before = await state(f);
      const key = randomUUID();
      expectError(await send(f, command, key), 400, 'VALIDATION_FAILED');
      expect(await state(f)).toEqual(before);
      expect(await keyRows(f, key)).toEqual([]);
      await send(f, body(), key).expect(201);
    },
  );

  it.each(['UNPAID', 'PAID', 'REFUNDED'] as const)(
    '%s 주문은 환불 대기가 아니므로 거절한다',
    async (paymentStatus) => {
      const f = await fixture();
      await context.db
        .update(s.orders)
        .set({ paymentStatus })
        .where(eq(s.orders.id, f.orderId));
      const before = await state(f);
      expectError(await send(f, body()), 409, 'REFUND_NOT_PENDING');
      expect(await state(f)).toEqual(before);
    },
  );

  it('같은 키는 재생, 다른 본문은 충돌, 다른 키·키 생략도 재환불할 수 없다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, body(), key).expect(201);
    const before = await state(f);
    const replay = await send(f, body(), key).expect(201);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expectError(
      await send(f, { ...body(), memo: '다른 내용' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(await send(f, body(), randomUUID()), 409, 'REFUND_NOT_PENDING');
    expectError(await send(f, body()), 409, 'REFUND_NOT_PENDING');
    const other = await registerAndLogin(context, 'ADMIN');
    expectError(
      await send(f, body(), key, other.authorization),
      409,
      'REFUND_NOT_PENDING',
    );
    expect(await state(f)).toEqual(before);
  });

  it.each(['SAME_KEY', 'DIFFERENT_KEYS', 'NO_KEY'] as const)(
    '동시 환불 %s도 실제 기록·알림은 하나만 만든다',
    async (mode) => {
      const f = await fixture();
      const key = randomUUID();
      const firstKey = mode === 'NO_KEY' ? undefined : key;
      let secondKey = firstKey;
      if (mode === 'DIFFERENT_KEYS') secondKey = randomUUID();
      const results = await Promise.all([
        send(f, body(), firstKey),
        send(f, body(), secondKey),
      ]);
      expect(results.some((r) => r.status === 201)).toBe(true);
      for (const result of results) {
        expect([201, 409]).toContain(result.status);
        if (result.status === 409)
          expect([
            'REFUND_NOT_PENDING',
            'IDEMPOTENCY_KEY_IN_PROGRESS',
          ]).toContain(errorResponseSchema.parse(result.body).error.code);
      }
      const after = await state(f);
      expect(after.payments.filter((p) => p.kind === 'REFUND')).toHaveLength(1);
      expect(
        after.notifications.filter((n) => n.template === 'REFUND_COMPLETED'),
      ).toHaveLength(1);
    },
  );

  it('고객·잘못된 토큰·미인증 요청을 차단하고 리소스 정보를 숨긴다', async () => {
    const f = await fixture();
    const before = await state(f);
    expectError(
      await send(f, body(), undefined, f.customer.authorization),
      403,
      'FORBIDDEN',
    );
    for (const token of ['Bearer broken', 'Bearer svc_invalid'])
      expectError(await send(f, body(), undefined, token), 401, 'UNAUTHORIZED');
    expectError(
      await request(context.app.getHttpServer()).post(url(f)).send(body()),
      401,
      'LOGIN_REQUIRED',
    );
    const missing = { ...f, orderNo: 'ORD-000000-9999' };
    expectError(
      await send(missing, {}, undefined, f.customer.authorization),
      403,
      'FORBIDDEN',
    );
    expectError(await send(missing, {}, 'x'.repeat(129)), 404, 'NOT_FOUND');
    expectError(await send(f, {}, 'x'.repeat(129)), 400, 'VALIDATION_FAILED');
    expect(await state(f)).toEqual(before);
  });

  it('키 128자·수단 40자 경계를 허용한다', async () => {
    const f = await fixture();
    const response = await send(
      f,
      { ...body(), method: 'X'.repeat(40) },
      'K'.repeat(128),
    ).expect(201);
    expect(orderRefundResponseSchema.parse(response.body).method).toHaveLength(
      40,
    );
  });

  it.each(['MISSING', 'DUPLICATE', 'UNSAFE', 'CURRENCY', 'ZERO'] as const)(
    '실제 결제 기록 %s 불일치는 변경 없이 중단한다',
    async (change) => {
      const f = await fixture();
      const [paid] = (await state(f)).payments;
      if (!paid) throw new Error('결제 fixture 없음');
      switch (change) {
        case 'MISSING':
          await context.db.delete(s.payments).where(eq(s.payments.id, paid.id));
          break;
        case 'DUPLICATE':
          await context.db
            .insert(s.payments)
            .values({ ...paid, id: randomUUID() });
          break;
        case 'UNSAFE':
          await context.db
            .update(s.payments)
            .set({ amountKrw: Number.MAX_SAFE_INTEGER + 1 })
            .where(eq(s.payments.id, paid.id));
          break;
        case 'CURRENCY':
          await context.db
            .update(s.payments)
            .set({ currency: 'USD' })
            .where(eq(s.payments.id, paid.id));
          break;
        case 'ZERO':
          await context.db
            .update(s.payments)
            .set({ amountKrw: 0 })
            .where(eq(s.payments.id, paid.id));
          break;
      }
      const before = await state(f);
      const key = randomUUID();
      expectError(await send(f, body(), key), 500, 'INTERNAL_ERROR');
      expect(await state(f)).toEqual(before);
      expect(await keyRows(f, key)).toEqual([]);
    },
  );

  it.each([
    'DISABLED',
    'INVITED',
    'DELETED',
    'TOKEN_CHANGED',
    'ROLE_CHANGED',
  ] as const)('계정 %s 변경 후 성공 응답도 재생하지 않는다', async (change) => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, body(), key).expect(201);
    const before = await state(f);
    await context.db
      .update(s.users)
      .set(accountChangePatch(change, 'CUSTOMER'))
      .where(eq(s.users.id, f.staff.user.id));
    expectError(
      await send(f, body(), key),
      change === 'ROLE_CHANGED' ? 403 : 401,
      change === 'ROLE_CHANGED' ? 'FORBIDDEN' : 'UNAUTHORIZED',
    );
    expect(await state(f)).toEqual(before);
  });

  it.each(['ACCOUNT', 'ORDER'] as const)(
    '최초 조회와 저장 사이 %s 변경도 다시 검사한다',
    async (change) => {
      const f = await fixture();
      const before = await state(f);
      const idempotency = context.app.get(IdempotencyService);
      const execute = idempotency.execute.bind(idempotency);
      const spy = jest
        .spyOn(idempotency, 'execute')
        .mockImplementationOnce(async (req, work) => {
          if (change === 'ACCOUNT')
            await context.db
              .update(s.users)
              .set({ role: 'CUSTOMER' })
              .where(eq(s.users.id, f.staff.user.id));
          else
            await context.db
              .update(s.orders)
              .set({ paymentStatus: 'REFUNDED' })
              .where(eq(s.orders.id, f.orderId));
          return execute(req, work);
        });
      try {
        expectError(
          await send(f, body(), randomUUID()),
          change === 'ACCOUNT' ? 401 : 409,
          change === 'ACCOUNT' ? 'UNAUTHORIZED' : 'REFUND_NOT_PENDING',
        );
        const after = await state(f);
        expect(after.payments).toEqual(before.payments);
        expect(after.notifications).toEqual(before.notifications);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(['payments', 'orders', 'notifications', 'idempotency_keys'] as const)(
    '%s 저장 실패는 전부 롤백하고 같은 키로 재시도할 수 있다',
    async (table) => {
      const f = await fixture();
      const before = await state(f);
      const key = randomUUID();
      const column = table === 'orders' ? 'id' : 'order_id';
      const condition =
        table === 'idempotency_keys'
          ? "NEW.key = TG_ARGV[0] AND NEW.status = 'COMPLETED'"
          : `NEW.${column}::text = TG_ARGV[0]`;
      const event =
        table === 'orders' || table === 'idempotency_keys'
          ? 'UPDATE'
          : 'INSERT';
      const value = table === 'idempotency_keys' ? key : f.orderId;
      // 식별자는 고정된 테이블 집합, 인수는 테스트가 생성한 UUID만 사용한다.
      await pool.query(
        `CREATE FUNCTION refund_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$`,
      );
      await pool.query(
        `CREATE TRIGGER refund_test_fail BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION refund_test_fail('${value}')`,
      );
      try {
        expectError(await send(f, body(), key), 500, 'INTERNAL_ERROR');
        expect(await state(f)).toEqual(before);
        expect(await keyRows(f, key)).toEqual([]);
      } finally {
        await pool.query(`DROP TRIGGER refund_test_fail ON ${table}`);
        await pool.query('DROP FUNCTION refund_test_fail()');
      }
      await send(f, body(), key).expect(201);
      expect(
        (await state(f)).payments.filter((p) => p.kind === 'REFUND'),
      ).toHaveLength(1);
    },
  );

  it('OpenAPI 요청·성공·오류·멱등성 계약을 노출한다', () => {
    const operation = buildOpenApiDocument(context.app).paths[
      '/api/v1/orders/{orderNo}/payments/refund-complete'
    ]?.post;
    expect(operation?.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { required: ['amountKrw', 'method', 'refundedAt'] },
        },
      },
    });
    expect(operation?.responses['201']).toHaveProperty(
      ['content', 'application/json', 'schema', 'required'],
      expect.arrayContaining([
        'orderNo',
        'paymentStatus',
        'refundedAt',
        'confirmedAt',
      ]),
    );
    for (const code of ['400', '401', '403', '404', '409'])
      expect(operation?.responses[code]).toBeDefined();
    expect(operation?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Idempotency-Key', required: false }),
      ]),
    );
  });
});
