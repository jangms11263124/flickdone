import { randomUUID } from 'node:crypto';
import { Global, HttpStatus, Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import type { Request } from 'express';
import type { App } from 'supertest/types';
import { ApiError } from '../../src/common/api-error';
import { CommonModule } from '../../src/common/common.module';
import { IdempotencyService } from '../../src/common/idempotency.service';
import { DRIZZLE } from '../../src/db/drizzle.module';
import * as s from '../../src/db/schema';
import { OrderAuthentication } from '../../src/orders/order-authentication';
import type { OrderActor } from '../../src/orders/order-authentication';
import { OrdersModule } from '../../src/orders/orders.module';
import { createLocalTestDatabase } from './local-test-database';
import { accountChangePatch } from './order-account-change';

type Database = Awaited<ReturnType<typeof createLocalTestDatabase>>;
type OrderStatus = typeof s.orders.$inferSelect.status;
type PaymentStatus = typeof s.orders.$inferSelect.paymentStatus;
type AccountChange = Parameters<typeof accountChangePatch>[0];

/** 오류 응답의 상태와 오류 코드를 본다 */
function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.body as unknown).toMatchObject({ error: { code } });
}

/**
 * 주문 상태 전환 API(`POST /orders/{orderNo}/status-events`) 시험 도구.
 * 실제 공통 모듈·주문 모듈·일회용 PostgreSQL을 쓰고, 인증만 토큰 표로 바꾼다.
 * 인증을 바꾸지 않은 앱(`closedApp`)도 함께 띄워 실제 인증 거절을 본다.
 */
export function createOrderStatusKit(defaults: {
  /** fixture 주문의 기본 상태·결제 상태 */
  status: OrderStatus;
  payment: PaymentStatus;
  /** 본문 없이 보낼 때의 기본 전환 */
  toStatus: string;
  /** 접수(RECEIVED)가 아닌 주문에 운영자 전환 이력(순번 2)을 남길지 */
  recordStatusEvent: boolean;
}) {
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

  async function start() {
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
    return { context, app, closedApp, idempotency };
  }

  async function stop() {
    await app?.close();
    await closedApp?.close();
    await context?.dispose();
    sessions.clear();
  }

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
      status?: OrderStatus;
      payment?: PaymentStatus;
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
        status: options.status ?? defaults.status,
        paymentStatus: options.payment ?? defaults.payment,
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
    if (defaults.recordStatusEvent && order.status !== 'RECEIVED') {
      await context.db.insert(s.orderStatusEvents).values({
        id: randomUUID(),
        orderId: order.id,
        seq: 2,
        fromStatus: 'RECEIVED',
        toStatus: order.status,
        applied: true,
        actorType: 'OPERATOR',
        actorUserId: operator.userId,
        source: 'WEB',
        occurredAt: order.statusOccurredAt,
      });
    }
    return { customer, operator, order };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const url = (f: Fixture) => `/api/v1/orders/${f.order.orderNo}/status-events`;
  function send(
    f: Fixture,
    body?: unknown,
    key?: string,
    token = f.operator.token,
  ) {
    const requestBody =
      body === undefined ? { toStatus: defaults.toStatus } : body;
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

  /** 성공 응답을 저장한 뒤 계정이 바뀌면 같은 키의 재생도 401이고 이력이 늘지 않는다 */
  async function expectNoReplayAfterAccountChange(
    change: AccountChange,
    eventCount: number,
  ) {
    const f = await fixture();
    const key = randomUUID();
    const body = { toStatus: defaults.toStatus };
    await send(f, body, key).expect(201);
    const patch = accountChangePatch(change, 'CUSTOMER');
    await context.db
      .update(s.users)
      .set(patch)
      .where(eq(s.users.id, f.operator.userId));
    expectError(await send(f, body, key), 401, 'UNAUTHORIZED');
    expect(await events(f)).toHaveLength(eventCount);
  }

  /** 새 키로 같은 전환을 5번 동시에 보내 실제 전환 1번(201)·중복 4번(200)을 확인한다 */
  async function sendConcurrently(f: Fixture): Promise<request.Response[]> {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        send(f, { toStatus: defaults.toStatus }, randomUUID()),
      ),
    );
    expect(
      responses.filter((response) => response.status === 201),
    ).toHaveLength(1);
    expect(
      responses.filter((response) => response.status === 200),
    ).toHaveLength(4);
    return responses;
  }

  return {
    start,
    stop,
    actor,
    fixture,
    url,
    send,
    current,
    events,
    keyRow,
    expectError,
    expectNoReplayAfterAccountChange,
    sendConcurrently,
  };
}

export type OrderStatusKit = ReturnType<typeof createOrderStatusKit>;
export type OrderStatusFixture = Awaited<ReturnType<OrderStatusKit['fixture']>>;
