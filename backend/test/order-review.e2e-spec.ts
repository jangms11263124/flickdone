import { randomUUID } from 'node:crypto';
import { Global, HttpStatus, Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import type { Request } from 'express';
import type { App } from 'supertest/types';
import { ApiError } from '../src/common/api-error';
import { CommonModule } from '../src/common/common.module';
import { IdempotencyService } from '../src/common/idempotency.service';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { OrderAuthentication } from '../src/orders/order-authentication';
import type { OrderActor } from '../src/orders/order-authentication';
import { OrdersModule } from '../src/orders/orders.module';
import { createLocalTestDatabase } from './support/local-test-database';
import { accountChangePatch } from './support/order-account-change';

type Database = Awaited<ReturnType<typeof createLocalTestDatabase>>;
type Fixture = Awaited<ReturnType<typeof fixture>>;
let context: Database;
let app: INestApplication<App>;
let closedApp: INestApplication<App>;
let idempotency: IdempotencyService;
let index = 0;
const sessions = new Map<string, OrderActor>();

@Global()
@Module({
  providers: [{ provide: DRIZZLE, useFactory: () => context.db }],
  exports: [DRIZZLE],
})
class TestDatabaseModule {}

async function actor(role: OrderActor['role'] = 'OPERATOR') {
  const id = randomUUID();
  await context.db.insert(s.users).values({
    id,
    publicId: `usr_${id.slice(0, 18)}`,
    email: `${id}@example.invalid`,
    role,
    status: 'ACTIVE',
  });
  const identity: OrderActor = { userId: id, role, tokenVersion: 0 };
  const token = `test_${randomUUID()}`;
  sessions.set(`Bearer ${token}`, identity);
  return { ...identity, token };
}

async function fixture(
  options: {
    status?: typeof s.orders.$inferSelect.status;
    payment?: typeof s.orders.$inferSelect.paymentStatus;
    role?: 'OPERATOR' | 'ADMIN';
  } = {},
) {
  const customer = await actor('CUSTOMER');
  const operator = await actor(options.role ?? 'OPERATOR');
  const policyId = randomUUID();
  await context.db.insert(s.pricingPolicies).values({
    id: policyId,
    version: randomUUID(),
    status: 'RETIRED',
    snapshot: {},
  });
  const quoteId = randomUUID();
  await context.db.insert(s.quotes).values({
    id: quoteId,
    quoteNo: `Q-261020-${String(++index).padStart(4, '0')}`,
    customerId: customer.userId,
    status: 'ACCEPTED',
    currentRevisionNo: 1,
  });
  const revisionId = randomUUID();
  await context.db.insert(s.quoteRevisions).values({
    id: revisionId,
    quoteId,
    revisionNo: 1,
    pricingPolicyId: policyId,
    machineProfileCode: 'SLA_F4',
    createdByType: 'CUSTOMER',
    vatRate: '0.1000',
    itemsTotalKrw: 22000,
    totalKrw: 22000,
    vatKrw: 2200,
  });
  const [order] = await context.db
    .insert(s.orders)
    .values({
      id: randomUUID(),
      orderNo: `ORD-261020-${String(index).padStart(4, '0')}`,
      customerId: customer.userId,
      quoteId,
      quoteRevisionId: revisionId,
      status: options.status ?? 'RECEIVED',
      paymentStatus: options.payment ?? 'UNPAID',
      itemsTotalKrw: 22000,
      totalKrw: 22000,
      vatKrw: 2200,
      vatRate: '0.1000',
      statusOccurredAt: new Date('2026-10-01T01:00:00Z'),
      updatedAt: new Date('2026-10-01T01:00:00Z'),
    })
    .returning();
  if (!order) throw new Error('fixture 주문 생성 실패');
  await context.db.insert(s.orderStatusEvents).values({
    id: randomUUID(),
    orderId: order.id,
    seq: 1,
    fromStatus: null,
    toStatus: 'RECEIVED',
    applied: true,
    actorType: 'CUSTOMER',
    actorUserId: customer.userId,
    source: 'WEB',
    occurredAt: order.createdAt,
  });
  return { customer, operator, order };
}

const url = (f: Fixture) => `/api/v1/orders/${f.order.orderNo}/status-events`;
function send(
  f: Fixture,
  body?: unknown,
  key?: string,
  token = f.operator.token,
) {
  const requestBody = body === undefined ? { toStatus: 'REVIEWING' } : body;
  const pending = request(app.getHttpServer())
    .post(url(f))
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(requestBody) ?? '');
  return key === undefined ? pending : pending.set('Idempotency-Key', key);
}
async function current(f: Fixture) {
  const [order] = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, f.order.id));
  if (!order) throw new Error('fixture 주문 없음');
  return order;
}
async function events(f: Fixture) {
  return context.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, f.order.id))
    .orderBy(s.orderStatusEvents.seq);
}
async function keyRow(f: Fixture, key: string) {
  return (
    await context.db
      .select()
      .from(s.idempotencyKeys)
      .where(
        and(
          eq(s.idempotencyKeys.scopeId, f.operator.userId),
          eq(s.idempotencyKeys.key, key),
        ),
      )
  )[0];
}
function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.body as unknown).toMatchObject({ error: { code } });
}

describe('Jira 30 주문 검토 — 실제 공통 모듈·PostgreSQL·HTTP', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
    const imports = [TestDatabaseModule, CommonModule, OrdersModule];
    const module = await Test.createTestingModule({ imports })
      .overrideProvider(OrderAuthentication)
      .useValue({
        authenticate: (req: Request) => {
          const identity = sessions.get(req.get('Authorization') ?? '');
          return identity
            ? Promise.resolve(identity)
            : Promise.reject(
                new ApiError(
                  HttpStatus.UNAUTHORIZED,
                  'UNAUTHORIZED',
                  '테스트 인증 실패',
                ),
              );
        },
      })
      .compile();
    app = module.createNestApplication();
    idempotency = module.get(IdempotencyService);
    app.setGlobalPrefix('api/v1');
    app.useLogger(false);
    await app.init();
    const closedModule = await Test.createTestingModule({ imports }).compile();
    closedApp = closedModule.createNestApplication();
    closedApp.setGlobalPrefix('api/v1');
    closedApp.useLogger(false);
    await closedApp.init();
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await closedApp?.close();
    await context?.dispose();
    sessions.clear();
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 접수 주문을 검토로 전환한다',
    async (role) => {
      const f = await fixture({ role });
      const response = await send(
        f,
        { toStatus: 'REVIEWING', reason: '최종 점검' },
        randomUUID(),
      );
      expect(response.status).toBe(201);
      expect(response.body as unknown).toMatchObject({
        seq: 2,
        fromStatus: 'RECEIVED',
        toStatus: 'REVIEWING',
        applied: true,
      });
      const state = await current(f);
      expect(state.status).toBe('REVIEWING');
      expect(state.paymentStatus).toBe('UNPAID');
      expect(state.productionStartedAt).toBeNull();
      const history = await events(f);
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        actorType: 'OPERATOR',
        actorUserId: f.operator.userId,
        source: 'WEB',
        reason: '최종 점검',
      });
      expect(history[1]?.id).toMatch(
        /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      );
      expect(history[1]?.occurredAt).toEqual(state.statusOccurredAt);
    },
  );

  it('운영자의 키 없는 요청도 허용한다', async () => {
    const f = await fixture();
    expect((await send(f)).status).toBe(201);
  });

  it.each([null, false, 0, ''])(
    '명시한 잘못된 본문 %j를 기본 검토 요청으로 바꾸지 않는다',
    async (body) => {
      const f = await fixture();
      const before = await current(f);
      expectError(await send(f, body), 400, 'VALIDATION_FAILED');
      expect(await current(f)).toEqual(before);
      expect(await events(f)).toHaveLength(1);
    },
  );

  it.each(s.paymentStatus.enumValues)(
    '검토 진입에 %s 결제 상태 제한을 추가하지 않는다',
    async (payment) => {
      const f = await fixture({ payment });
      expect((await send(f)).status).toBe(201);
      expect((await current(f)).paymentStatus).toBe(payment);
    },
  );

  it('입력 시각·출처 대신 서버의 WEB·시각을 기록한다', async () => {
    const f = await fixture();
    const before = Date.now();
    await send(f, {
      toStatus: 'REVIEWING',
      occurredAt: '2099-01-01T00:00:00Z',
      source: 'MES',
    }).expect(201);
    const event = (await events(f))[1];
    expect(event?.source).toBe('WEB');
    expect(event?.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(event?.occurredAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('같은 키·같은 요청은 기존 201만 재생하고 이력을 추가하지 않는다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, { toStatus: 'REVIEWING', reason: '확인' }, key);
    const before = await current(f);
    const replay = await send(
      f,
      { reason: '확인', toStatus: 'REVIEWING' },
      key,
    );
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect(await events(f)).toHaveLength(2);
    expect(await current(f)).toEqual(before);
    expect(await keyRow(f, key)).toMatchObject({
      status: 'COMPLETED',
      responseStatus: 201,
      responseBody: first.body as unknown,
    });
  });

  it('같은 키·다른 내용은 거부한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, { toStatus: 'REVIEWING' }, key);
    expectError(
      await send(f, { toStatus: 'REVIEWING', reason: '변경' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expect(await events(f)).toHaveLength(2);
  });

  it('새 키의 동일 상태 요청은 200 DUPLICATE, 같은 키 재생은 이력 없음', async () => {
    const f = await fixture();
    await send(f);
    const before = await current(f);
    const key = randomUUID();
    const duplicate = await send(f, { toStatus: 'REVIEWING' }, key);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body as unknown).toMatchObject({
      seq: 3,
      fromStatus: 'REVIEWING',
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });
    const replay = await send(f, { toStatus: 'REVIEWING' }, key);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(await current(f)).toEqual(before);
    expect(await events(f)).toHaveLength(3);
  });

  it.each(
    s.orderStatus.enumValues.filter(
      (status) => !['RECEIVED', 'REVIEWING'].includes(status),
    ),
  )('%s에서 검토로 되돌리지 않는다', async (status) => {
    const f = await fixture({ status });
    const key = randomUUID();
    const before = await current(f);
    expectError(
      await send(f, { toStatus: 'REVIEWING' }, key),
      409,
      'INVALID_STATUS_TRANSITION',
    );
    expect(await current(f)).toEqual(before);
    expect(await events(f)).toHaveLength(1);
    expect(await keyRow(f, key)).toBeUndefined();
  });

  it.each([
    {},
    { toStatus: 'unknown' },
    { toStatus: 1 },
    { toStatus: 'REVIEWING', reason: 7 },
  ])('잘못된 본문 %j의 필드 오류를 공통 모듈로 보관·재생한다', async (body) => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, body, key);
    expectError(first, 400, 'VALIDATION_FAILED');
    expect(first.body as unknown).toMatchObject({
      error: { details: { fields: expect.any(Array) as unknown } },
    });
    const replay = await send(f, body, key);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect(await events(f)).toHaveLength(1);
  });

  it('보관된 형식 오류와 다른 본문은 같은 키로 고칠 수 없다', async () => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, { toStatus: 'REVIEWING', reason: 1 }, key);
    expectError(
      await send(f, { toStatus: 'REVIEWING' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    await send(f, { toStatus: 'REVIEWING' }, randomUUID()).expect(201);
  });

  it('128자 키 허용, 129자 키는 이력 없이 거부한다', async () => {
    const f = await fixture();
    expectError(
      await send(f, { toStatus: 'REVIEWING' }, 'x'.repeat(129)),
      400,
      'VALIDATION_FAILED',
    );
    expect(await events(f)).toHaveLength(1);
    await send(f, { toStatus: 'REVIEWING' }, 'x'.repeat(128)).expect(201);
  });

  it('고객 권한은 소유·본문·멱등성보다 먼저 차단한다', async () => {
    const f = await fixture();
    expectError(
      await send(f, {}, 'x'.repeat(129), f.customer.token),
      403,
      'FORBIDDEN',
    );
    expect(await events(f)).toHaveLength(1);
  });

  it('존재하지 않는 주문은 본문·키 검사보다 먼저 404', async () => {
    const user = await actor();
    const response = await request(app.getHttpServer())
      .post('/api/v1/orders/ORD-missing/status-events')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'x'.repeat(129))
      .send({});
    expectError(response, 404, 'NOT_FOUND');
  });

  it('인증이 없으면 401이며 임의 헤더로 우회할 수 없다', async () => {
    const f = await fixture();
    const response = await request(closedApp.getHttpServer())
      .post(url(f))
      .set('Authorization', 'Bearer fake-token')
      .set('X-User-Id', f.operator.userId)
      .send({ toStatus: 'REVIEWING' });
    expectError(response, 401, 'UNAUTHORIZED');
    expect(await events(f)).toHaveLength(1);
  });

  it.each([
    'DISABLED',
    'INVITED',
    'DELETED',
    'TOKEN_CHANGED',
    'ROLE_CHANGED',
  ] as const)(
    '%s 사용자에게는 저장된 응답도 재생하지 않는다',
    async (change) => {
      const f = await fixture();
      const key = randomUUID();
      await send(f, { toStatus: 'REVIEWING' }, key).expect(201);
      const patch = accountChangePatch(change, 'CUSTOMER');
      await context.db
        .update(s.users)
        .set(patch)
        .where(eq(s.users.id, f.operator.userId));
      expectError(
        await send(f, { toStatus: 'REVIEWING' }, key),
        401,
        'UNAUTHORIZED',
      );
      expect(await events(f)).toHaveLength(2);
    },
  );

  it.each(['DISABLED', 'TOKEN_CHANGED', 'ROLE_CHANGED'] as const)(
    '인증 확인 후 %s로 바뀌어도 쓰기 트랜잭션에서 다시 차단한다',
    async (change) => {
      const f = await fixture();
      const key = randomUUID();
      const execute = idempotency.execute.bind(idempotency);
      const spy = jest
        .spyOn(idempotency, 'execute')
        .mockImplementationOnce(async (req, work) => {
          const patch = accountChangePatch(change, 'CUSTOMER');
          await context.db
            .update(s.users)
            .set(patch)
            .where(eq(s.users.id, f.operator.userId));
          // 계정 변경 시점만 제어하고 키 처리·트랜잭션은 실제 공통 구현을 사용한다.
          return execute(req, work);
        });
      try {
        expectError(
          await send(f, { toStatus: 'REVIEWING' }, key),
          401,
          'UNAUTHORIZED',
        );
        expect((await current(f)).status).toBe('RECEIVED');
        expect(await events(f)).toHaveLength(1);
        expect(await keyRow(f, key)).toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('동시 요청 5개는 실제 전환 1회·중복 이력 4회로 순번을 보장한다', async () => {
    const f = await fixture();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        send(f, { toStatus: 'REVIEWING' }, randomUUID()),
      ),
    );
    expect(
      responses.filter((response) => response.status === 201),
    ).toHaveLength(1);
    expect(
      responses.filter((response) => response.status === 200),
    ).toHaveLength(4);
    const history = await events(f);
    expect(history.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      history.filter(
        (event) => event.applied && event.toStatus === 'REVIEWING',
      ),
    ).toHaveLength(1);
  });

  it('같은 키 동시 요청은 처리 중 409 또는 저장 응답만 반환한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => send(f, { toStatus: 'REVIEWING' }, key)),
    );
    expect(
      responses.every(
        (response) => response.status === 201 || response.status === 409,
      ),
    ).toBe(true);
    expect(responses.some((response) => response.status === 201)).toBe(true);
    expect(await events(f)).toHaveLength(2);
  });

  it('주체가 다르면 같은 키를 독립적으로 사용한다', async () => {
    const f = await fixture();
    const other = await actor('ADMIN');
    const key = randomUUID();
    await send(f, { toStatus: 'REVIEWING' }, key).expect(201);
    await send(f, { toStatus: 'REVIEWING' }, key, other.token).expect(200);
    expect(await events(f)).toHaveLength(3);
  });

  it('같은 주체·키를 다른 주문 경로에 재사용하면 거부한다', async () => {
    const f = await fixture();
    const other = await fixture();
    const key = randomUUID();
    await send(f, { toStatus: 'REVIEWING' }, key).expect(201);
    expectError(
      await send(other, { toStatus: 'REVIEWING' }, key, f.operator.token),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expect(await events(other)).toHaveLength(1);
  });

  it.each(['orders', 'order_status_events', 'idempotency_keys'] as const)(
    '%s 저장 실패는 주문·이력·응답을 함께 롤백하고 재시도 가능',
    async (table) => {
      const f = await fixture();
      const key = randomUUID();
      const before = await current(f);
      const columns = {
        orders: 'id',
        order_status_events: 'order_id',
        idempotency_keys: 'key',
      } as const;
      const column = columns[table];
      const value = table === 'idempotency_keys' ? key : f.order.id;
      // 테이블·컬럼은 위 고정 enum뿐이며 값은 DB 파라미터 대신 trigger argument로 안전하게 인용한다.
      await context.pool.query(
        `CREATE FUNCTION review_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.${column}::text = TG_ARGV[0] AND ${table === 'idempotency_keys' ? "NEW.status = 'COMPLETED'" : 'true'} THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$`,
      );
      await context.pool.query(
        `CREATE TRIGGER review_test_fail BEFORE ${table === 'order_status_events' ? 'INSERT' : 'UPDATE'} ON ${table} FOR EACH ROW EXECUTE FUNCTION review_test_fail('${value}')`,
      );
      try {
        expectError(
          await send(f, { toStatus: 'REVIEWING' }, key),
          500,
          'INTERNAL_ERROR',
        );
        expect(await current(f)).toEqual(before);
        expect(await events(f)).toHaveLength(1);
        expect(await keyRow(f, key)).toBeUndefined();
      } finally {
        await context.pool.query(`DROP TRIGGER review_test_fail ON ${table}`);
        await context.pool.query('DROP FUNCTION review_test_fail()');
      }
      await send(f, { toStatus: 'REVIEWING' }, key).expect(201);
      expect(await events(f)).toHaveLength(2);
    },
  );

  it('중복 검토는 생산 시각·금액을 보존하고 알림을 생성하지 않는다', async () => {
    const f = await fixture({ status: 'REVIEWING' });
    await context.db
      .update(s.orders)
      .set({ productionStartedAt: new Date('2026-09-01T00:00:00Z') })
      .where(eq(s.orders.id, f.order.id));
    const before = await current(f);
    await send(f).expect(200);
    expect(await current(f)).toEqual(before);
    const notifications = await context.db
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.orderId, f.order.id));
    expect(notifications).toHaveLength(0);
  });
});
