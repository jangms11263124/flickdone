import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { Request } from 'express';
import type { App } from 'supertest/types';
import { CommonModule } from '../src/common/common.module';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import {
  OrderAuthentication,
  UnconfiguredOrderAuthentication,
} from '../src/orders/order-authentication';
import type { OrderActor } from '../src/orders/order-authentication';
import { orderCreatedResponseSchema } from '../src/orders/order-creation.schema';
import { expectedDueDate } from '../src/orders/order-creation.service';
import { OrdersModule } from '../src/orders/orders.module';
import { createLocalTestDatabase } from './support/local-test-database';
import { createOrderFixture } from './support/order-creation.fixture';
import { expectMailable } from './support/notification-render';

type Status = (typeof s.orderStatus.enumValues)[number];
type Fixture = Awaited<ReturnType<typeof fixture>>;
let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
let app: INestApplication<App>;
const sessions = new Map<string, OrderActor>();
const unknownToken = new UnconfiguredOrderAuthentication();
const kstDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(at);
// 재제작 납기가 휴일을 건너뛰는지 보려고 다음 날을 휴일로 둔다.
const HOLIDAY = kstDate(new Date(Date.now() + 86400000));

@Global()
@Module({
  providers: [{ provide: DRIZZLE, useFactory: () => context.db }],
  exports: [DRIZZLE],
})
class TestDatabaseModule {}

/** 토큰 문자열을 요청자에 연결한다. 실제 서명 검증은 인증 테스트가 맡는다 */
function signIn(actor: OrderActor) {
  const token = `test_${randomUUID()}`;
  sessions.set(`Bearer ${token}`, actor);
  return token;
}

async function staff(role: 'OPERATOR' | 'ADMIN') {
  const userId = randomUUID();
  await context.db.insert(s.users).values({
    id: userId,
    publicId: `usr_${userId.slice(0, 18)}`,
    email: `${userId}@example.invalid`,
    role,
    status: 'ACTIVE',
  });
  return { userId, token: signIn({ userId, role, tokenVersion: 0 }) };
}

/** 실제 주문 API로 접수 주문을 만든 뒤, 시험할 출발 상태만 DB로 맞춘다 */
async function fixture(
  options: {
    status?: Status;
    payment?: typeof s.orders.$inferSelect.paymentStatus;
    printingStartedAt?: Date;
    role?: 'OPERATOR' | 'ADMIN';
  } = {},
) {
  const quote = await createOrderFixture(context.db);
  const customer = {
    userId: quote.user.id,
    email: quote.user.email,
    token: signIn(quote.actor),
  };
  const operator = await staff(options.role ?? 'OPERATOR');
  const created = await request(app.getHttpServer())
    .post('/api/v1/orders')
    .set('Authorization', `Bearer ${customer.token}`)
    .set('Idempotency-Key', randomUUID())
    .send(quote.command)
    .expect(201);
  const { orderNo } = orderCreatedResponseSchema.parse(created.body);
  const status = options.status ?? 'REVIEWING';
  const printed = ['PRINTING', 'COMPLETED', 'SHIPPED'].includes(status);
  const [order] = await context.db
    .update(s.orders)
    .set({
      status,
      paymentStatus:
        options.payment ?? (status === 'RECEIVED' ? 'UNPAID' : 'PAID'),
      printingStartedAt:
        options.printingStartedAt ??
        (printed ? new Date('2026-10-02T01:00:00Z') : null),
    })
    .where(eq(s.orders.orderNo, orderNo))
    .returning();
  if (!order) throw new Error('fixture 주문 생성 실패');
  return { customer, operator, order };
}

function send(
  f: Fixture,
  body: object,
  token = f.operator.token,
  key?: string,
) {
  const pending = request(app.getHttpServer())
    .post(`/api/v1/orders/${f.order.orderNo}/status-events`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);
  return key === undefined ? pending : pending.set('Idempotency-Key', key);
}

/** Jira 128 되돌림·재제작 시험의 품목·되돌림 도우미 */
async function items(f: Fixture) {
  return context.db
    .select()
    .from(s.orderItems)
    .where(eq(s.orderItems.orderId, f.order.id))
    .orderBy(s.orderItems.itemNo);
}
async function bothItems(f: Fixture) {
  const [first, second] = await items(f);
  if (!first || !second) throw new Error('fixture 품목 2개가 필요합니다');
  return [first, second] as const;
}
function rollback(f: Fixture, body: Record<string, unknown>, key?: string) {
  return send(
    f,
    { toStatus: 'QUEUED', reason: '출력 실패', ...body },
    undefined,
    key,
  );
}

function confirmPayment(f: Fixture, body: Record<string, unknown> = {}) {
  return request(app.getHttpServer())
    .post(`/api/v1/orders/${f.order.orderNo}/payments/confirm`)
    .set('Authorization', `Bearer ${f.operator.token}`)
    .send({
      amountKrw: f.order.totalKrw + f.order.vatKrw,
      method: 'BANK_TRANSFER',
      paidAt: '2026-10-03T02:00:00Z',
      ...body,
    });
}

/** 주문 행, 상태 이력, 이 시험이 만든 알림 */
async function state(f: Fixture) {
  const { db } = context;
  const [order] = await db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, f.order.id));
  const history = await db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, f.order.id))
    .orderBy(s.orderStatusEvents.seq);
  const mails = await db
    .select()
    .from(s.notifications)
    .where(eq(s.notifications.orderId, f.order.id));
  await expectMailable(db, mails); // 전이·되돌림 알림도 발송기가 메일로 만들 수 있어야 함 (Jira 131)
  // 주문 접수 알림은 준비 단계(POST /orders)에서 생긴다.
  return {
    order,
    history,
    mails: mails.filter((mail) => mail.template !== 'ORDER_RECEIVED'),
  };
}

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.body as unknown).toMatchObject({ error: { code } });
}

/** 거부된 요청은 주문·이력·알림을 바꾸지 않는다 */
async function expectUnchanged(f: Fixture, run: () => Promise<void>) {
  const before = await state(f);
  await run();
  expect(await state(f)).toEqual(before);
}

describe('Jira 127 주문 제작·출고·취소·반려 전이', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
    await context.db
      .insert(s.policySettings)
      .values({ key: 'CALENDAR', value: { holidays: [HOLIDAY] } });
    const module = await Test.createTestingModule({
      imports: [TestDatabaseModule, CommonModule, OrdersModule],
    })
      .overrideProvider(OrderAuthentication)
      .useValue({
        authenticate: (req: Request) => {
          const actor = sessions.get(req.get('Authorization') ?? '');
          return actor ? Promise.resolve(actor) : unknownToken.authenticate();
        },
      })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useLogger(false);
    await app.init();
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await context?.dispose();
    sessions.clear();
  });

  describe('권한·검사 순서', () => {
    it('모르는 토큰은 401', async () => {
      const f = await fixture();
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, { toStatus: 'CANCELLED' }, 'unknown'),
          401,
          'UNAUTHORIZED',
        );
      });
    });

    it.each([
      { toStatus: 'REVIEWING' },
      { toStatus: 'PRINTING' },
      { toStatus: 'QUEUED', reason: '재제작', fault: 'COMPANY' },
      {},
    ])('고객의 취소 외 요청 %j은 키·본문 검사보다 먼저 403', async (body) => {
      const f = await fixture();
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, body, f.customer.token, 'x'.repeat(129)),
          403,
          'FORBIDDEN',
        );
      });
    });

    it('고객이 남의 주문을 취소하면 404', async () => {
      const f = await fixture();
      const other = await fixture();
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, { toStatus: 'CANCELLED' }, other.customer.token),
          404,
          'NOT_FOUND',
        );
      });
    });

    it.each([undefined, '   '])(
      '반려 사유가 %j이면 끝난 주문이어도 상태 검사보다 먼저 400',
      async (reason) => {
        for (const status of ['REVIEWING', 'SHIPPED'] as const) {
          const f = await fixture({ status });
          await expectUnchanged(f, async () => {
            expectError(
              await send(f, { toStatus: 'REJECTED', reason }),
              400,
              'VALIDATION_FAILED',
            );
          });
        }
      },
    );
  });

  describe('운영자 제작 진행', () => {
    it.each(['OPERATOR', 'ADMIN'] as const)(
      '%s가 QUEUED → PRINTING이면 처음 출력 시각과 알림을 남긴다',
      async (role) => {
        const f = await fixture({ status: 'QUEUED', role });
        const response = await send(f, { toStatus: 'PRINTING' });
        expect(response.status).toBe(201);
        expect(response.body as unknown).toEqual({
          seq: 2,
          fromStatus: 'QUEUED',
          toStatus: 'PRINTING',
          applied: true,
          recordedAt: expect.any(String) as unknown,
        });
        const { order, history, mails } = await state(f);
        expect(order?.status).toBe('PRINTING');
        expect(order?.printingStartedAt).toEqual(order?.statusOccurredAt);
        expect(history.at(-1)).toMatchObject({
          applied: true,
          actorType: 'OPERATOR',
          actorUserId: f.operator.userId,
          source: 'WEB',
        });
        expect(mails).toEqual([
          expect.objectContaining({
            userId: f.customer.userId,
            template: 'ORDER_PRINTING',
            recipientEmail: f.customer.email,
            dedupeKey: `ORDER:${f.order.id}:2`,
            status: 'PENDING',
          }),
        ]);
      },
    );

    it('재제작으로 돌아온 QUEUED의 PRINTING은 처음 출력 시각을 지키고 알리지 않는다', async () => {
      const printingStartedAt = new Date('2026-10-02T01:00:00Z');
      const f = await fixture({ status: 'QUEUED', printingStartedAt });
      await send(f, { toStatus: 'PRINTING' }).expect(201);
      const { order, mails } = await state(f);
      expect(order?.status).toBe('PRINTING');
      expect(order?.printingStartedAt).toEqual(printingStartedAt);
      expect(mails).toHaveLength(0);
    });

    it.each([
      ['PRINTING', 'COMPLETED', 'ORDER_COMPLETED'],
      ['COMPLETED', 'SHIPPED', 'ORDER_SHIPPED'],
    ] as const)(
      '%s → %s는 출력 시각을 유지하고 %s 알림',
      async (from, to, template) => {
        const f = await fixture({ status: from });
        await send(f, { toStatus: to }).expect(201);
        const { order, mails } = await state(f);
        expect(order?.status).toBe(to);
        expect(order?.printingStartedAt).toEqual(f.order.printingStartedAt);
        expect(mails.map((mail) => mail.template)).toEqual([template]);
      },
    );

    it.each([
      ['QUEUED', 'COMPLETED'],
      ['QUEUED', 'SHIPPED'],
      ['PRINTING', 'SHIPPED'],
      ['RECEIVED', 'PRINTING'],
      ['COMPLETED', 'PRINTING'],
      ['REVIEWING', 'RECEIVED'],
      ['QUEUED', 'REVIEWING'],
      ['QUEUED', 'RECEIVED'],
    ] as const)('건너뛰기·뒤로 가기 %s → %s는 409', async (from, to) => {
      const f = await fixture({ status: from });
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, { toStatus: to }),
          409,
          'INVALID_STATUS_TRANSITION',
        );
      });
    });

    it.each(['RECEIVED', 'PRINTING'] as const)(
      '이미 %s면 200 DUPLICATE로 기록만 하고 알림·시각은 그대로',
      async (status) => {
        const f = await fixture({ status });
        const before = await state(f);
        const response = await send(f, { toStatus: status });
        expect(response.status).toBe(200);
        expect(response.body as unknown).toMatchObject({
          applied: false,
          notAppliedReason: 'DUPLICATE',
        });
        const after = await state(f);
        expect(after.order).toEqual(before.order);
        expect(after.history).toHaveLength(before.history.length + 1);
        expect(after.mails).toHaveLength(0);
      },
    );
  });

  describe('반려', () => {
    it('REVIEWING → REJECTED는 다듬은 사유를 남기고 견적은 되살리지 않는다', async () => {
      const f = await fixture({ status: 'REVIEWING', payment: 'UNPAID' });
      await send(f, { toStatus: 'REJECTED', reason: '  파일 손상  ' }).expect(
        201,
      );
      const { order, history, mails } = await state(f);
      expect([order?.status, order?.paymentStatus]).toEqual([
        'REJECTED',
        'UNPAID',
      ]);
      expect(history.at(-1)?.reason).toBe('파일 손상');
      expect(mails.map((mail) => mail.template)).toEqual(['ORDER_REJECTED']);
      const [quote] = await context.db
        .select()
        .from(s.quotes)
        .where(eq(s.quotes.id, f.order.quoteId));
      expect(quote?.status).toBe('ACCEPTED');
    });

    it.each(['RECEIVED', 'QUEUED', 'PRINTING'] as const)(
      '%s에서 반려하면 409',
      async (status) => {
        const f = await fixture({ status });
        await expectUnchanged(f, async () => {
          expectError(
            await send(f, { toStatus: 'REJECTED', reason: '불가' }),
            409,
            'INVALID_STATUS_TRANSITION',
          );
        });
      },
    );
  });

  describe('취소', () => {
    it.each(['RECEIVED', 'REVIEWING'] as const)(
      '고객이 %s에서 취소하면 고객 이력과 알림을 남긴다',
      async (status) => {
        const f = await fixture({ status, payment: 'UNPAID' });
        await send(f, { toStatus: 'CANCELLED' }, f.customer.token).expect(201);
        const { order, history, mails } = await state(f);
        expect([order?.status, order?.paymentStatus]).toEqual([
          'CANCELLED',
          'UNPAID',
        ]);
        expect(history.at(-1)).toMatchObject({
          toStatus: 'CANCELLED',
          actorType: 'CUSTOMER',
          actorUserId: f.customer.userId,
          source: 'WEB',
        });
        expect(mails.map((mail) => mail.template)).toEqual(['ORDER_CANCELLED']);
      },
    );

    it.each(['QUEUED', 'PRINTING', 'COMPLETED'] as const)(
      '고객은 %s에서 취소할 수 없다',
      async (status) => {
        const f = await fixture({ status });
        await expectUnchanged(f, async () => {
          expectError(
            await send(f, { toStatus: 'CANCELLED' }, f.customer.token),
            409,
            'INVALID_STATUS_TRANSITION',
          );
        });
      },
    );

    it.each([
      ['RECEIVED', 'OPERATOR'],
      ['REVIEWING', 'OPERATOR'],
      ['QUEUED', 'OPERATOR'],
      ['QUEUED', 'ADMIN'],
    ] as const)('%s 주문을 %s가 취소한다', async (status, role) => {
      const f = await fixture({ status, role });
      await send(f, { toStatus: 'CANCELLED' }).expect(201);
      const { order, history } = await state(f);
      expect(order?.status).toBe('CANCELLED');
      expect(history.at(-1)?.actorType).toBe('OPERATOR');
    });

    it('한 번이라도 출력한 QUEUED 주문(재제작 대기)은 운영자도 취소할 수 없다', async () => {
      const f = await fixture({
        status: 'QUEUED',
        printingStartedAt: new Date('2026-10-02T01:00:00Z'),
      });
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, { toStatus: 'CANCELLED' }),
          409,
          'INVALID_STATUS_TRANSITION',
        );
      });
    });

    it.each(['PRINTING', 'COMPLETED'] as const)(
      '운영자도 %s에서는 취소할 수 없다',
      async (status) => {
        const f = await fixture({ status });
        await expectUnchanged(f, async () => {
          expectError(
            await send(f, { toStatus: 'CANCELLED' }),
            409,
            'INVALID_STATUS_TRANSITION',
          );
        });
      },
    );
  });

  describe('결제', () => {
    it.each([
      ['CANCELLED', undefined],
      ['REJECTED', '재고 없음'],
    ] as const)(
      'PAID 주문이 %s되면 같은 트랜잭션에서 환불 대기',
      async (to, reason) => {
        const f = await fixture({ status: 'REVIEWING', payment: 'PAID' });
        await send(f, { toStatus: to, reason }).expect(201);
        expect((await state(f)).order).toMatchObject({
          status: to,
          paymentStatus: 'REFUND_REQUESTED',
        });
      },
    );

    it('취소와 결제 확인이 동시에 와도 결제와 환불 대기가 어긋나지 않는다', async () => {
      for (let round = 0; round < 3; round++) {
        const f = await fixture({ status: 'REVIEWING', payment: 'UNPAID' });
        const [cancel, payment] = await Promise.all([
          send(f, { toStatus: 'CANCELLED' }),
          confirmPayment(f),
        ]);
        expect(cancel.status).toBe(201);
        const payments = await context.db
          .select()
          .from(s.payments)
          .where(eq(s.payments.orderId, f.order.id));
        const { order } = await state(f);
        if (payment.status === 201) {
          expect(order?.paymentStatus).toBe('REFUND_REQUESTED');
          expect(payments).toHaveLength(1);
        } else {
          expectError(payment, 409, 'INVALID_STATUS_TRANSITION');
          expect(order?.paymentStatus).toBe('UNPAID');
          expect(payments).toHaveLength(0);
        }
        expect(order?.status).toBe('CANCELLED');
      }
    });
  });

  describe('끝난 상태', () => {
    it.each([
      ['SHIPPED', 'PRINTING', 'OPERATOR'],
      ['SHIPPED', 'CANCELLED', 'OPERATOR'],
      ['SHIPPED', 'CANCELLED', 'CUSTOMER'],
      ['CANCELLED', 'QUEUED', 'OPERATOR'],
      ['CANCELLED', 'REJECTED', 'OPERATOR'],
      ['REJECTED', 'CANCELLED', 'OPERATOR'],
      ['REJECTED', 'CANCELLED', 'CUSTOMER'],
    ] as const)('%s에서 %s 요청(%s)은 409', async (from, to, who) => {
      const f = await fixture({ status: from });
      const token = who === 'CUSTOMER' ? f.customer.token : f.operator.token;
      await expectUnchanged(f, async () => {
        expectError(
          await send(f, { toStatus: to, reason: '사유' }, token),
          409,
          'INVALID_STATUS_TRANSITION',
        );
      });
    });

    it.each(['CUSTOMER', 'OPERATOR'] as const)(
      '취소된 주문을 %s가 또 취소하면 200 DUPLICATE, 알림 없음',
      async (who) => {
        const f = await fixture({ status: 'CANCELLED' });
        const token = who === 'CUSTOMER' ? f.customer.token : f.operator.token;
        const response = await send(f, { toStatus: 'CANCELLED' }, token);
        expect(response.status).toBe(200);
        expect(response.body as unknown).toMatchObject({
          applied: false,
          notAppliedReason: 'DUPLICATE',
        });
        expect((await state(f)).mails).toHaveLength(0);
      },
    );
  });

  describe('멱등성', () => {
    it('같은 키 재요청은 처음 응답만 돌려주고 이력·알림을 늘리지 않는다', async () => {
      const f = await fixture({ status: 'QUEUED' });
      const key = randomUUID();
      const first = await send(f, { toStatus: 'PRINTING' }, undefined, key);
      expect(first.status).toBe(201);
      const again = await send(f, { toStatus: 'PRINTING' }, undefined, key);
      expect(again.status).toBe(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      const { history, mails } = await state(f);
      expect(history).toHaveLength(2);
      expect(mails).toHaveLength(1);
    });

    it('상태 때문에 409를 받은 키는 저장하지 않아 다시 판단한다', async () => {
      const f = await fixture({ status: 'REVIEWING' });
      const key = randomUUID();
      expectError(
        await send(f, { toStatus: 'PRINTING' }, undefined, key),
        409,
        'INVALID_STATUS_TRANSITION',
      );
      await send(f, { toStatus: 'QUEUED' }).expect(201);
      await send(f, { toStatus: 'PRINTING' }, undefined, key).expect(201);
      expect((await state(f)).order?.status).toBe('PRINTING');
    });
  });

  describe('Jira 128 되돌림·재제작', () => {
    const remakeDueDate = (days: number) =>
      expectedDueDate(kstDate(new Date()), days, [HOLIDAY]);
    const dateOf = (value: Date | null | undefined) =>
      value?.toISOString().slice(0, 10);
    const templates = async (f: Fixture) =>
      (await state(f)).mails.map((mail) => mail.template).toSorted();

    describe('검사', () => {
      it.each(['other', 'missing'] as const)(
        'itemNos에 이 주문의 품목이 아닌 번호(%s)가 있으면 키·본문 검사보다 먼저 400',
        async (kind) => {
          const f = await fixture({ status: 'PRINTING' });
          const [own] = await bothItems(f);
          const foreign =
            kind === 'other'
              ? (await bothItems(await fixture()))[0].itemNo
              : 'ORD-000000-0000-01';
          await expectUnchanged(f, async () => {
            const response = await rollback(
              f,
              { fault: 'COMPANY', itemNos: [own.itemNo, foreign] },
              'x'.repeat(129),
            );
            expectError(response, 400, 'VALIDATION_FAILED');
            expect(response.body as unknown).toMatchObject({
              error: { details: { fields: [{ path: 'itemNos' }] } },
            });
          });
        },
      );

      it.each([
        [{ fault: 'COMPANY', remakeChargeKrw: 1000 }, 'remakeChargeKrw'],
        [{ fault: 'CUSTOMER', remakeChargeKrw: -1 }, 'remakeChargeKrw'],
        [{ fault: 'CUSTOMER', remakeChargeKrw: 10.5 }, 'remakeChargeKrw'],
        [{ fault: 'COMPANY', itemNos: [] }, 'itemNos'],
        [{ fault: 'OTHER' }, 'fault'],
        [{ fault: 'COMPANY', reason: '  ' }, 'reason'],
        [{ reason: '출력 실패' }, 'fault'],
      ] as const)('되돌림 요청 %j는 400 (%s)', async (body, path) => {
        const f = await fixture({ status: 'PRINTING' });
        await expectUnchanged(f, async () => {
          const response = await rollback(f, body);
          expectError(response, 400, 'VALIDATION_FAILED');
          expect(response.body as unknown).toMatchObject({
            error: {
              details: {
                fields: expect.arrayContaining([
                  expect.objectContaining({ path }),
                ]) as unknown,
              },
            },
          });
        });
      });

      it('되돌림 품목 번호가 겹치면 400', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const [first] = await bothItems(f);
        await expectUnchanged(f, async () => {
          expectError(
            await rollback(f, {
              fault: 'COMPANY',
              itemNos: [first.itemNo, first.itemNo],
            }),
            400,
            'VALIDATION_FAILED',
          );
        });
      });
    });

    describe('회사 귀책', () => {
      it.each([
        ['PRINTING', 'OPERATOR'],
        ['COMPLETED', 'ADMIN'],
      ] as const)(
        '%s → QUEUED(%s)는 재제작 횟수만 늘리고 청구·납기·알림이 없다',
        async (status, role) => {
          const f = await fixture({ status, role });
          const response = await rollback(f, {
            fault: 'COMPANY',
            reason: '  레진 오염  ',
          });
          expect(response.status).toBe(201);
          expect(response.body as unknown).toMatchObject({
            fromStatus: status,
            toStatus: 'QUEUED',
            applied: true,
          });
          const { order, history, mails } = await state(f);
          expect(order).toMatchObject({
            status: 'QUEUED',
            remakeCount: 1,
            remakeChargeKrw: 0,
            remakeChargeVatKrw: 0,
            printingStartedAt: f.order.printingStartedAt,
            productionStartedAt: f.order.productionStartedAt,
          });
          expect(history.at(-1)).toMatchObject({
            isRollback: true,
            fault: 'COMPANY',
            reason: '레진 오염',
            rollbackItemNos: null,
            remakeChargeKrw: null,
            remakeDueDate: null,
            actorType: 'OPERATOR',
          });
          expect((await items(f)).map((item) => item.remakeCount)).toEqual([
            1, 1,
          ]);
          expect(mails).toHaveLength(0);
        },
      );

      it('itemNos를 주면 그 품목만 재제작 횟수가 늘어난다', async () => {
        const f = await fixture({ status: 'COMPLETED' });
        const [, second] = await bothItems(f);
        await rollback(f, {
          fault: 'COMPANY',
          itemNos: [second.itemNo],
        }).expect(201);
        expect((await items(f)).map((item) => item.remakeCount)).toEqual([
          0, 1,
        ]);
        expect((await state(f)).history.at(-1)?.rollbackItemNos).toEqual([
          second.itemNo,
        ]);
      });

      it('이전 고객 귀책 청구가 미납이면 회사 귀책으로 되돌려도 출력할 수 없다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        await context.db
          .update(s.orders)
          .set({ remakeChargeKrw: 1000, remakeChargeVatKrw: 100 })
          .where(eq(s.orders.id, f.order.id));
        await rollback(f, { fault: 'COMPANY' }).expect(201);
        const response = await send(f, { toStatus: 'PRINTING' });
        expectError(response, 409, 'PAYMENT_REQUIRED');
        expect(response.body as unknown).toMatchObject({
          error: { details: { reason: 'REMAKE_CHARGE' } },
        });
      });
    });

    describe('고객 귀책', () => {
      it('청구액을 생략하면 재제작 품목 합계로 청구하고 부가세·새 납기·안내 알림을 남긴다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const charge = (await items(f)).reduce(
          (sum, item) => sum + item.lineTotalKrw,
          0,
        );
        await rollback(f, { fault: 'CUSTOMER' }).expect(201);
        const { order, history, mails } = await state(f);
        const event = history.at(-1);
        expect(order).toMatchObject({
          status: 'QUEUED',
          remakeCount: 1,
          remakeChargeKrw: charge,
          remakeChargeVatKrw: Math.round(charge * 0.1),
        });
        expect(event).toMatchObject({
          isRollback: true,
          fault: 'CUSTOMER',
          remakeChargeKrw: charge,
        });
        expect(dateOf(event?.remakeDueDate)).toBe(remakeDueDate(5));
        expect(mails).toEqual([
          expect.objectContaining({
            template: 'ORDER_REMAKE_CHARGE',
            recipientEmail: f.customer.email,
            dedupeKey: `REMAKE_CHARGE:${f.order.id}:${event?.seq}`,
            status: 'PENDING',
          }),
        ]);
      });

      it('시나리오 15: 품목 합계 12,593·254,092 주문의 두 번째 품목만 청구액 없이 되돌리면 254,092 + 부가세 25,409, 납기는 그 품목 기준 / 회사 귀책에 청구액은 400', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const [first, second] = await bothItems(f);
        for (const [row, lineTotalKrw] of [
          [first, 12593],
          [second, 254092],
        ] as const)
          await context.db
            .update(s.orderItems)
            .set({ lineTotalKrw })
            .where(eq(s.orderItems.id, row.id));
        // 다른 품목의 긴 납기는 새 납기에 들어가지 않는다
        await context.db
          .update(s.quoteRevisionItems)
          .set({ leadTimeBusinessDays: 8 })
          .where(eq(s.quoteRevisionItems.id, first.quoteRevisionItemId));
        await expectUnchanged(f, async () => {
          expectError(
            await rollback(f, { fault: 'COMPANY', remakeChargeKrw: 1000 }),
            400,
            'VALIDATION_FAILED',
          );
        });
        await rollback(f, {
          fault: 'CUSTOMER',
          itemNos: [second.itemNo],
        }).expect(201);
        const detail = await request(app.getHttpServer())
          .get(`/api/v1/orders/${f.order.orderNo}`)
          .set('Authorization', `Bearer ${f.operator.token}`)
          .expect(200);
        expect(detail.body as unknown).toMatchObject({
          remakeCharge: {
            totalKrw: 254092,
            vatKrw: 25409,
            paidKrw: 0,
            pending: true,
            dueDate: remakeDueDate(5),
          },
        });
      });

      it.each([
        [12345, 1235],
        [0, 0],
      ])(
        '청구액 %d원이면 부가세는 %d원(원 단위 반올림), 미납이 없을 때만 바로 출력',
        async (charge, vat) => {
          const f = await fixture({ status: 'PRINTING' });
          await rollback(f, {
            fault: 'CUSTOMER',
            remakeChargeKrw: charge,
          }).expect(201);
          expect((await state(f)).order).toMatchObject({
            remakeChargeKrw: charge,
            remakeChargeVatKrw: vat,
          });
          await send(f, { toStatus: 'PRINTING' }).expect(charge ? 409 : 201);
        },
      );

      it.each([
        ['한 품목', 5],
        ['전 품목', 8],
      ] as const)(
        '%s 재제작의 새 납기는 그 품목들의 납기 일수 중 최대(%d영업일)로 휴일을 건너뛴다',
        async (scope, days) => {
          const f = await fixture({ status: 'PRINTING' });
          const [first, second] = await bothItems(f);
          await context.db
            .update(s.quoteRevisionItems)
            .set({ leadTimeBusinessDays: 8 })
            .where(eq(s.quoteRevisionItems.id, second.quoteRevisionItemId));
          await rollback(f, {
            fault: 'CUSTOMER',
            ...(scope === '한 품목' ? { itemNos: [first.itemNo] } : {}),
          }).expect(201);
          expect(dateOf((await state(f)).history.at(-1)?.remakeDueDate)).toBe(
            remakeDueDate(days),
          );
        },
      );

      it('입금 확인 전에는 출력을 막고, 두 번째 청구는 누계에 더한다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        await rollback(f, { fault: 'CUSTOMER', remakeChargeKrw: 1000 }).expect(
          201,
        );
        expectError(
          await send(f, { toStatus: 'PRINTING' }),
          409,
          'PAYMENT_REQUIRED',
        );
        expectError(
          await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 1000 }),
          400,
          'PAYMENT_AMOUNT_MISMATCH',
        );
        await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 1100 }).expect(
          201,
        );
        await send(f, { toStatus: 'PRINTING' }).expect(201);
        const paid = await state(f);
        expect(paid.order).toMatchObject({
          status: 'PRINTING',
          paymentStatus: 'PAID',
          printingStartedAt: f.order.printingStartedAt,
        });
        // 재출력은 첫 PRINTING이 아니므로 알리지 않는다.
        expect(await templates(f)).toEqual([
          'ORDER_REMAKE_CHARGE',
          'REMAKE_PAYMENT_CONFIRMED',
        ]);
        const remakePayments = await context.db
          .select()
          .from(s.payments)
          .where(eq(s.payments.orderId, f.order.id));
        expect(remakePayments).toEqual([
          expect.objectContaining({
            kind: 'PAYMENT',
            purpose: 'REMAKE',
            status: 'SUCCEEDED',
            amountKrw: 1100,
          }),
        ]);

        await rollback(f, { fault: 'CUSTOMER', remakeChargeKrw: 2000 }).expect(
          201,
        );
        expect((await state(f)).order).toMatchObject({
          remakeCount: 2,
          remakeChargeKrw: 3000,
          remakeChargeVatKrw: 300,
        });
        await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 2200 }).expect(
          201,
        );
        expectError(
          await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 2200 }),
          409,
          'PAYMENT_ALREADY_CONFIRMED',
        );
        await send(f, { toStatus: 'PRINTING' }).expect(201);
      });

      it('미납 청구가 없는 주문의 재제작 입금 확인은 409', async () => {
        const f = await fixture({ status: 'QUEUED' });
        expectError(
          await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 1100 }),
          409,
          'PAYMENT_ALREADY_CONFIRMED',
        );
      });

      it('취소된 주문은 미납 청구가 남아 있어도 재제작 입금을 확인하지 않는다', async () => {
        const f = await fixture({ status: 'CANCELLED' });
        await context.db
          .update(s.orders)
          .set({ remakeChargeKrw: 1000, remakeChargeVatKrw: 100 })
          .where(eq(s.orders.id, f.order.id));
        expectError(
          await confirmPayment(f, { purpose: 'REMAKE', amountKrw: 1100 }),
          409,
          'INVALID_STATUS_TRANSITION',
        );
      });
    });

    describe('완료 알림', () => {
      it('완료 뒤 재제작한 주문은 다시 완료해도 알리지 않는다', async () => {
        const f = await fixture({ status: 'QUEUED' });
        for (const toStatus of ['PRINTING', 'COMPLETED'] as const)
          await send(f, { toStatus }).expect(201);
        await rollback(f, { fault: 'COMPANY' }).expect(201);
        for (const toStatus of ['PRINTING', 'COMPLETED'] as const)
          await send(f, { toStatus }).expect(201);
        expect(await templates(f)).toEqual([
          'ORDER_COMPLETED',
          'ORDER_PRINTING',
        ]);
      });

      it('완료 전에 되돌린 주문의 첫 완료는 알린다', async () => {
        const f = await fixture({ status: 'QUEUED' });
        await send(f, { toStatus: 'PRINTING' }).expect(201);
        await rollback(f, { fault: 'COMPANY' }).expect(201);
        for (const toStatus of ['PRINTING', 'COMPLETED'] as const)
          await send(f, { toStatus }).expect(201);
        expect(await templates(f)).toEqual([
          'ORDER_COMPLETED',
          'ORDER_PRINTING',
        ]);
      });
    });

    describe('멱등성·동시성', () => {
      it('사유·귀책 누락 400은 키에 저장하지 않아 같은 키로 고쳐 보낼 수 있다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const key = randomUUID();
        expectError(
          await rollback(f, { reason: '출력 실패' }, key),
          400,
          'VALIDATION_FAILED',
        );
        await rollback(f, { fault: 'COMPANY' }, key).expect(201);
      });

      it('같은 키로 다시 보낸 되돌림은 횟수·청구를 두 번 늘리지 않는다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const key = randomUUID();
        const body = { fault: 'CUSTOMER', remakeChargeKrw: 500 };
        const first = await rollback(f, body, key);
        expect(first.status).toBe(201);
        const again = await rollback(f, body, key);
        expect(again.headers['idempotent-replayed']).toBe('true');
        expect(again.body).toEqual(first.body);
        expect((await state(f)).order).toMatchObject({
          remakeCount: 1,
          remakeChargeKrw: 500,
        });
        expect((await items(f)).map((item) => item.remakeCount)).toEqual([
          1, 1,
        ]);
      });

      it('동시에 온 되돌림 두 건은 한 번만 적용한다', async () => {
        const f = await fixture({ status: 'PRINTING' });
        const responses = await Promise.all([
          rollback(f, { fault: 'CUSTOMER', remakeChargeKrw: 500 }),
          rollback(f, { fault: 'CUSTOMER', remakeChargeKrw: 500 }),
        ]);
        expect(
          responses.map((r) => r.status).toSorted((x, y) => x - y),
        ).toEqual([200, 201]);
        expect((await state(f)).order).toMatchObject({
          remakeCount: 1,
          remakeChargeKrw: 500,
        });
      });

      it('재제작 입금 확인과 출력 시작이 동시에 와도 입금 전에 출력하지 않는다', async () => {
        for (let round = 0; round < 3; round++) {
          const f = await fixture({ status: 'PRINTING' });
          await rollback(f, {
            fault: 'CUSTOMER',
            remakeChargeKrw: 1000,
          }).expect(201);
          const [payment, printing] = await Promise.all([
            confirmPayment(f, { purpose: 'REMAKE', amountKrw: 1100 }),
            send(f, { toStatus: 'PRINTING' }),
          ]);
          expect(payment.status).toBe(201);
          const { order, history } = await state(f);
          if (printing.status === 201) {
            const [paidRow] = await context.db
              .select()
              .from(s.payments)
              .where(eq(s.payments.orderId, f.order.id));
            expect(paidRow?.createdAt.getTime()).toBeLessThanOrEqual(
              history.at(-1)?.recordedAt.getTime() ?? 0,
            );
            expect(order?.status).toBe('PRINTING');
          } else {
            expectError(printing, 409, 'PAYMENT_REQUIRED');
            expect(order?.status).toBe('QUEUED');
          }
        }
      });
    });
  });
});
