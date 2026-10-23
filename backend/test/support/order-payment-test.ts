import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import request from 'supertest';
import { errorResponseSchema } from '../../src/common/openapi';
import { PG_POOL } from '../../src/db/drizzle.module';
import * as s from '../../src/db/schema';
import { accountChangePatch } from './order-account-change';
import type {
  AuthenticatedOrder,
  OrderAuthHarness,
} from './order-auth.fixture';

export function expectPaymentError(
  response: request.Response,
  status: number,
  code: string,
) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}

/** 지연된 context로 두 HTTP 경로에 같은 요청·스냅샷·멱등성 조회를 사용한다. */
export function createOrderPaymentTestTools(
  context: () => OrderAuthHarness,
  endpoint: 'confirm' | 'refund-complete',
) {
  const url = (f: AuthenticatedOrder) =>
    `/api/v1/orders/${f.orderNo}/payments/${endpoint}`;
  function send(
    f: AuthenticatedOrder,
    command: unknown,
    key?: string,
    authorization = f.staff.authorization,
  ) {
    const pending = request(context().app.getHttpServer())
      .post(url(f))
      .set('Authorization', authorization)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(command) ?? '');
    if (key !== undefined) pending.set('Idempotency-Key', key);
    return pending;
  }
  async function state(f: AuthenticatedOrder) {
    const { db } = context();
    const [order] = await db
      .select()
      .from(s.orders)
      .where(eq(s.orders.id, f.orderId));
    const payments = await db
      .select()
      .from(s.payments)
      .where(eq(s.payments.orderId, f.orderId))
      .orderBy(s.payments.id);
    const notifications = await db
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.orderId, f.orderId))
      .orderBy(s.notifications.id);
    const events = await db
      .select()
      .from(s.orderStatusEvents)
      .where(eq(s.orderStatusEvents.orderId, f.orderId))
      .orderBy(s.orderStatusEvents.seq);
    return { order, payments, notifications, events };
  }
  function keyRows(f: AuthenticatedOrder, key: string) {
    return context()
      .db.select()
      .from(s.idempotencyKeys)
      .where(
        and(
          eq(s.idempotencyKeys.scopeType, 'USER'),
          eq(s.idempotencyKeys.scopeId, f.staff.user.id),
          eq(s.idempotencyKeys.key, key),
        ),
      );
  }
  return { url, send, state, keyRows };
}

type PaymentTestTools = ReturnType<typeof createOrderPaymentTestTools>;
type WriteTable = 'payments' | 'orders' | 'notifications' | 'idempotency_keys';

/** 호출한 일회용 DB의 특정 쓰기에만 장애를 주입하고 항상 트리거·함수를 정리한다. */
async function withWriteFailure(
  pool: Pool,
  table: WriteTable,
  orderId: string,
  key: string,
  work: () => Promise<void>,
) {
  const column = table === 'orders' ? 'id' : 'order_id';
  const condition =
    table === 'idempotency_keys'
      ? "NEW.key = TG_ARGV[0] AND NEW.status = 'COMPLETED'"
      : `NEW.${column}::text = TG_ARGV[0]`;
  const event =
    table === 'orders' || table === 'idempotency_keys' ? 'UPDATE' : 'INSERT';
  const value = table === 'idempotency_keys' ? key : orderId;
  // 식별자는 고정 union, 인수는 테스트가 생성한 UUID만 사용한다.
  await pool.query(
    `CREATE FUNCTION payment_write_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$`,
  );
  try {
    await pool.query(
      `CREATE TRIGGER payment_write_test_fail BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION payment_write_test_fail('${value}')`,
    );
    try {
      await work();
    } finally {
      await pool.query(`DROP TRIGGER payment_write_test_fail ON ${table}`);
    }
  } finally {
    await pool.query('DROP FUNCTION payment_write_test_fail()');
  }
}

/** 같은 보안·원자성 기준을 결제와 환불의 실제 HTTP 경로 각각에 적용한다. */
export function orderPaymentMutationContractTests(options: {
  context: () => OrderAuthHarness;
  fixture: () => Promise<AuthenticatedOrder>;
  body: () => unknown;
  tools: PaymentTestTools;
  kind: 'PAYMENT' | 'REFUND';
}) {
  const { context, fixture, body, tools, kind } = options;
  it.each([
    'DISABLED',
    'INVITED',
    'DELETED',
    'TOKEN_CHANGED',
    'ROLE_CHANGED',
  ] as const)('계정 %s 변경 후 성공 응답도 재생하지 않는다', async (change) => {
    const f = await fixture();
    const key = randomUUID();
    await tools.send(f, body(), key).expect(201);
    const before = await tools.state(f);
    await context()
      .db.update(s.users)
      .set(accountChangePatch(change, 'CUSTOMER'))
      .where(eq(s.users.id, f.staff.user.id));
    expectPaymentError(
      await tools.send(f, body(), key),
      change === 'ROLE_CHANGED' ? 403 : 401,
      change === 'ROLE_CHANGED' ? 'FORBIDDEN' : 'UNAUTHORIZED',
    );
    expect(await tools.state(f)).toEqual(before);
  });

  it.each(['payments', 'orders', 'notifications', 'idempotency_keys'] as const)(
    '%s 저장 실패는 전부 롤백하고 같은 키로 재시도할 수 있다',
    async (table) => {
      const f = await fixture();
      const before = await tools.state(f);
      const key = randomUUID();
      await withWriteFailure(
        context().app.get<Pool>(PG_POOL),
        table,
        f.orderId,
        key,
        async () => {
          expectPaymentError(
            await tools.send(f, body(), key),
            500,
            'INTERNAL_ERROR',
          );
          expect(await tools.state(f)).toEqual(before);
          expect(await tools.keyRows(f, key)).toEqual([]);
        },
      );
      await tools.send(f, body(), key).expect(201);
      expect(
        (await tools.state(f)).payments.filter((p) => p.kind === kind),
      ).toHaveLength(1);
    },
  );
}
