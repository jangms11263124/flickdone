import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  buildOpenApiDocument,
  errorResponseSchema,
} from '../src/common/openapi';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { orderPaymentHistoryResponseSchema } from '../src/orders/order-payment-history.schema';
import { accountChangePatch } from './support/order-account-change';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import type {
  AuthenticatedOrder,
  OrderAuthHarness,
} from './support/order-auth.fixture';

let context: OrderAuthHarness;
const fixture = () => authenticatedOrder(context, 'REVIEWING');
const url = (f: AuthenticatedOrder) => `/api/v1/orders/${f.orderNo}/payments`;

function get(
  f: AuthenticatedOrder,
  query = '',
  authorization = f.customer.authorization,
) {
  return request(context.app.getHttpServer())
    .get(`${url(f)}${query}`)
    .set('Authorization', authorization);
}

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}

async function record(
  f: AuthenticatedOrder,
  patch?: Partial<typeof s.payments.$inferInsert>,
) {
  const [row] = await context.db
    .insert(s.payments)
    .values({
      id: uuidv7(),
      orderId: f.orderId,
      kind: 'PAYMENT',
      purpose: 'ORDER',
      provider: 'MANUAL',
      status: 'SUCCEEDED',
      method: 'BANK_TRANSFER',
      amountKrw: 29700,
      currency: 'KRW',
      confirmedBy: f.staff.user.id,
      occurredAt: new Date('2026-10-20T01:00:00Z'),
      createdAt: new Date('2026-10-20T01:30:00Z'),
      ...patch,
    })
    .returning();
  if (!row) throw new Error('결제 내역 테스트 데이터 생성 실패');
  return row;
}

async function unchangedState(f: AuthenticatedOrder) {
  const order = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, f.orderId));
  const payments = await context.db
    .select()
    .from(s.payments)
    .where(eq(s.payments.orderId, f.orderId))
    .orderBy(s.payments.id);
  const events = await context.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, f.orderId))
    .orderBy(s.orderStatusEvents.seq);
  const notifications = await context.db
    .select()
    .from(s.notifications)
    .where(eq(s.notifications.orderId, f.orderId))
    .orderBy(s.notifications.id);
  const keys = await context.db
    .select()
    .from(s.idempotencyKeys)
    .orderBy(s.idempotencyKeys.key);
  return { order, payments, events, notifications, keys };
}

describe('Jira 100 결제·환불 내역 조회 — 실제 JWT·PostgreSQL·HTTP', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness();
    context.app.useLogger(false);
  }, 30000);

  beforeEach(async () => {
    // 이 suite의 일회용 DB만 초기화하며 실제 인증은 그대로 사용한다.
    await context.db.delete(s.rateLimitCounters);
  });

  afterAll(async () => {
    await context?.close();
  });

  it('정상 주문의 빈 내역은 기본 페이지와 200을 반환한다', async () => {
    const f = await fixture();
    const response = await get(f).expect(200);
    expect(orderPaymentHistoryResponseSchema.parse(response.body)).toEqual({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    });
  });

  it('99번으로 저장한 실제 결제를 고객이 조회하고 개인정보·내부 필드는 받지 않는다', async () => {
    const f = await fixture();
    const memo = `internal-${randomUUID()}`;
    const paidAt = '2026-10-20T01:00:00Z';
    const confirmed = await request(context.app.getHttpServer())
      .post(`${url(f)}/confirm`)
      .set('Authorization', f.staff.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ amountKrw: 29700, method: 'BANK_TRANSFER', paidAt, memo })
      .expect(201);
    const before = await unchangedState(f);
    const response = await get(f)
      .set('Idempotency-Key', randomUUID())
      .expect(200);
    const result = orderPaymentHistoryResponseSchema.parse(response.body);
    expect(result).toMatchObject({ page: 1, size: 20, total: 1 });
    expect(result.items).toEqual([
      {
        kind: 'PAYMENT',
        purpose: 'ORDER',
        status: 'SUCCEEDED',
        method: 'BANK_TRANSFER',
        amountKrw: 29700,
        currency: 'KRW',
        occurredAt: '2026-10-20T01:00:00.000Z',
        createdAt: (confirmed.body as { confirmedAt: string }).confirmedAt,
      },
    ]);
    expect(JSON.stringify(response.body)).not.toContain(memo);
    expect(JSON.stringify(response.body)).not.toContain(f.customer.user.id);
    expect(JSON.stringify(response.body)).not.toContain(f.staff.user.id);
    expect(await unchangedState(f)).toEqual(before);
    await get(f).expect(200);
    expect(await unchangedState(f)).toEqual(before);
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s는 직원 메모를 보되 내부 ID·PG 거래값은 받지 않는다',
    async (role) => {
      const f = await fixture();
      const staff =
        role === 'OPERATOR' ? f.staff : await registerAndLogin(context, role);
      const row = await record(f, {
        memo: '운영자 확인 메모',
        provider: 'PG',
        providerRef: `private-${randomUUID()}`,
      });
      const response = await get(f, '', staff.authorization).expect(200);
      const result = orderPaymentHistoryResponseSchema.parse(response.body);
      expect(result.items[0]?.memo).toBe('운영자 확인 메모');
      for (const secret of [
        row.id,
        row.orderId,
        row.confirmedBy,
        row.providerRef,
      ]) {
        expect(JSON.stringify(response.body)).not.toContain(secret);
      }
      expect(new Set(Object.keys(result.items[0] ?? {}))).toEqual(
        new Set([
          'kind',
          'purpose',
          'status',
          'method',
          'amountKrw',
          'currency',
          'occurredAt',
          'createdAt',
          'memo',
        ]),
      );
    },
  );

  it('결제·환불, 주문 대금·재제작 대금, 성공·실패 기록을 그대로 구분한다', async () => {
    const f = await fixture();
    await record(f, { kind: 'PAYMENT', purpose: 'ORDER', status: 'SUCCEEDED' });
    await record(f, {
      kind: 'PAYMENT',
      purpose: 'REMAKE',
      status: 'FAILED',
      method: null,
      amountKrw: 0,
    });
    await record(f, { kind: 'REFUND', purpose: 'ORDER', status: 'SUCCEEDED' });
    const result = orderPaymentHistoryResponseSchema.parse(
      (await get(f).expect(200)).body,
    );
    expect(result.total).toBe(3);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'PAYMENT',
          purpose: 'ORDER',
          status: 'SUCCEEDED',
        }),
        expect.objectContaining({
          kind: 'PAYMENT',
          purpose: 'REMAKE',
          status: 'FAILED',
          method: null,
          amountKrw: 0,
        }),
        expect.objectContaining({
          kind: 'REFUND',
          purpose: 'ORDER',
          status: 'SUCCEEDED',
        }),
      ]),
    );
  });

  it('취소·반려·환불 완료 주문도 본인의 이력을 조회할 수 있다', async () => {
    const f = await fixture();
    await record(f, { kind: 'REFUND' });
    for (const status of ['CANCELLED', 'REJECTED', 'SHIPPED'] as const) {
      await context.db
        .update(s.orders)
        .set({ status, paymentStatus: 'REFUNDED' })
        .where(eq(s.orders.id, f.orderId));
      expect(
        orderPaymentHistoryResponseSchema.parse((await get(f).expect(200)).body)
          .total,
      ).toBe(1);
    }
  });

  it('발생 시각→기록 시각→내부 ID 내림차순 정렬을 페이지 사이에도 유지한다', async () => {
    const f = await fixture();
    await record(f, {
      method: 'OLD_EVENT',
      createdAt: new Date('2026-10-21T12:00:00Z'),
    });
    await record(f, {
      method: 'NEW_EVENT',
      occurredAt: new Date('2026-10-21T01:00:00Z'),
    });
    const ties = [];
    for (const method of ['TIE_A', 'TIE_B']) {
      ties.push(
        await record(f, {
          method,
          occurredAt: new Date('2026-10-21T01:00:00Z'),
          createdAt: new Date('2026-10-21T02:00:00Z'),
        }),
      );
    }
    const expected = [...ties]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .map((p) => p.method);
    expected.push('NEW_EVENT', 'OLD_EVENT');
    const first = orderPaymentHistoryResponseSchema.parse(
      (await get(f, '?page=1&size=2').expect(200)).body,
    );
    const second = orderPaymentHistoryResponseSchema.parse(
      (await get(f, '?page=2&size=2').expect(200)).body,
    );
    expect([...first.items, ...second.items].map((p) => p.method)).toEqual(
      expected,
    );
    expect(first).toMatchObject({ page: 1, size: 2, total: 4 });
    expect(second).toMatchObject({ page: 2, size: 2, total: 4 });
    expect((await get(f, '?page=1&size=2').expect(200)).body).toEqual(first);
    expect(
      orderPaymentHistoryResponseSchema.parse(
        (await get(f, '?page=3&size=2').expect(200)).body,
      ),
    ).toEqual({ items: [], page: 3, size: 2, total: 4 });
  });

  it('타인 주문과 그 결제는 404, 직원의 같은 주문 조회는 200이다', async () => {
    const f = await fixture();
    await record(f);
    const other = await registerAndLogin(context);
    expectError(await get(f, '', other.authorization), 404, 'NOT_FOUND');
    expectError(await get(f, '?page=0', other.authorization), 404, 'NOT_FOUND');
    await get(f, '', f.staff.authorization).expect(200);
    const noOrder = { ...f, orderNo: 'ORD-000000-9999' };
    expectError(await get(noOrder), 404, 'NOT_FOUND');
    expectError(
      await get(noOrder, '?page=0', f.staff.authorization),
      404,
      'NOT_FOUND',
    );
  });

  it('다른 주문의 내역은 목록·전체 건수에 섞이지 않는다', async () => {
    const f = await fixture();
    const other = await fixture();
    await record(other, { memo: '다른 주문' });
    const result = orderPaymentHistoryResponseSchema.parse(
      (await get(f, '', f.staff.authorization).expect(200)).body,
    );
    expect(result).toEqual({ items: [], page: 1, size: 20, total: 0 });
  });

  it.each([
    '?page=0',
    '?page=-1',
    '?page=1.5',
    '?page=abc',
    '?page=',
    '?page=1&page=2',
    '?page=1e2',
    '?page=9007199254740992',
    '?size=0',
    '?size=101',
    '?size=1.5',
    '?size=abc',
    '?size=',
    '?size=1&size=2',
    '?page=9007199254740991&size=100',
  ])('잘못된 페이지 쿼리 %s는 400이다', async (query) => {
    const f = await fixture();
    expectError(await get(f, query), 400, 'VALIDATION_FAILED');
  });

  it('size 100 경계와 미지의 쿼리로 권한을 바꾸지 못함을 확인한다', async () => {
    const f = await fixture();
    const result = orderPaymentHistoryResponseSchema.parse(
      (await get(f, '?size=100&role=ADMIN&includeInternal=true').expect(200))
        .body,
    );
    expect(result.size).toBe(100);
    const other = await registerAndLogin(context);
    expectError(
      await get(
        f,
        '?customerId=' + f.customer.user.id + '&role=ADMIN',
        other.authorization,
      ),
      404,
      'NOT_FOUND',
    );
  });

  it.each(['DISABLED', 'INVITED', 'DELETED', 'TOKEN_CHANGED'] as const)(
    '계정 %s 변경 뒤 기존 JWT를 거절한다',
    async (change) => {
      const f = await fixture();
      await context.db
        .update(s.users)
        .set(accountChangePatch(change, 'CUSTOMER'))
        .where(eq(s.users.id, f.customer.user.id));
      expectError(await get(f), 401, 'UNAUTHORIZED');
    },
  );

  it('운영자가 고객으로 강등되면 타인 주문 접근이 즉시 차단된다', async () => {
    const f = await fixture();
    await context.db
      .update(s.users)
      .set({ role: 'CUSTOMER' })
      .where(eq(s.users.id, f.staff.user.id));
    expectError(await get(f, '', f.staff.authorization), 404, 'NOT_FOUND');
  });

  it('헤더·JWT 추가 claim으로 고객을 관리자로 가장하지 못한다', async () => {
    const f = await fixture();
    const other = await registerAndLogin(context);
    const token = await context.jwt.signAsync({
      sub: other.user.publicId,
      tv: 0,
      role: 'ADMIN',
    });
    expectError(
      await get(f, '', `Bearer ${token}`)
        .set('X-User-Id', f.customer.user.id)
        .set('X-Role', 'ADMIN'),
      404,
      'NOT_FOUND',
    );
  });

  it('미인증·변조·만료 JWT와 유효한 MES 서비스 토큰도 거절한다', async () => {
    const f = await fixture();
    expectError(
      await request(context.app.getHttpServer()).get(url(f)),
      401,
      'LOGIN_REQUIRED',
    );
    expectError(await get(f, '', 'Bearer broken'), 401, 'UNAUTHORIZED');
    const expired = await context.jwt.signAsync(
      { sub: f.customer.user.publicId, tv: 0 },
      { expiresIn: -1 },
    );
    expectError(await get(f, '', `Bearer ${expired}`), 401, 'UNAUTHORIZED');
    const token = `svc_${randomBytes(24).toString('base64url')}`;
    await context.db.insert(s.serviceClients).values({
      id: uuidv7(),
      publicId: `svc_${randomUUID().slice(0, 18)}`,
      name: '결제 조회 접근 차단 테스트',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      scopes: ['PRODUCTION_READ'],
    });
    expectError(await get(f, '', `Bearer ${token}`), 401, 'UNAUTHORIZED');
  });

  it('정밀도를 잃는 DB 금액은 내부 정보 없이 500으로 차단한다', async () => {
    const f = await fixture();
    await record(f, { amountKrw: Number.MAX_SAFE_INTEGER + 1 });
    const response = await get(f);
    expectError(response, 500, 'INTERNAL_ERROR');
    expect(response.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: '서버 오류가 발생했습니다',
        details: {},
      },
    });
  });

  it('GET 경로의 응답·인증·페이지·오류를 OpenAPI로 제공한다', () => {
    const operation = buildOpenApiDocument(context.app).paths[
      '/api/v1/orders/{orderNo}/payments'
    ]?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.responses['200']).toHaveProperty(
      ['content', 'application/json', 'schema', 'required'],
      ['items', 'page', 'size', 'total'],
    );
    expect(operation?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'page', in: 'query' }),
        expect.objectContaining({ name: 'size', in: 'query' }),
      ]),
    );
    for (const code of ['400', '401', '403', '404'])
      expect(operation?.responses[code]).toBeDefined();
  });
});
