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
import { OrdersModule } from '../src/orders/orders.module';
import { createLocalTestDatabase } from './support/local-test-database';
import { createOrderFixture } from './support/order-creation.fixture';

type Status = (typeof s.orderStatus.enumValues)[number];
type Fixture = Awaited<ReturnType<typeof fixture>>;
let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
let app: INestApplication<App>;
const sessions = new Map<string, OrderActor>();
const unknownToken = new UnconfiguredOrderAuthentication();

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
  body: unknown,
  token = f.operator.token,
  key?: string,
) {
  const pending = request(app.getHttpServer())
    .post(`/api/v1/orders/${f.order.orderNo}/status-events`)
    .set('Authorization', `Bearer ${token}`)
    .send(body as object);
  return key === undefined ? pending : pending.set('Idempotency-Key', key);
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

    it.each([{ toStatus: 'REVIEWING' }, { toStatus: 'PRINTING' }, {}])(
      '고객의 취소 외 요청 %j은 키·본문 검사보다 먼저 403',
      async (body) => {
        const f = await fixture();
        await expectUnchanged(f, async () => {
          expectError(
            await send(f, body, f.customer.token, 'x'.repeat(129)),
            403,
            'FORBIDDEN',
          );
        });
      },
    );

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
          request(app.getHttpServer())
            .post(`/api/v1/orders/${f.order.orderNo}/payments/confirm`)
            .set('Authorization', `Bearer ${f.operator.token}`)
            .send({
              amountKrw: f.order.totalKrw + f.order.vatKrw,
              method: 'BANK_TRANSFER',
              paidAt: '2026-10-03T02:00:00Z',
            }),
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
});
