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
  /** 금액 불일치는 형식 오류가 아니므로 기록을 남기지 않고, 같은 키로 고쳐 보낼 수 있다 */
  async function expectAmountMismatch(
    f: AuthenticatedOrder,
    command: object,
    valid: object,
  ) {
    const before = await state(f);
    const key = randomUUID();
    expectPaymentError(
      await send(f, command, key),
      400,
      'PAYMENT_AMOUNT_MISMATCH',
    );
    expect(await state(f)).toEqual(before);
    expect(await keyRows(f, key)).toEqual([]);
    await send(f, valid, key).expect(201);
  }
  /** 형식 오류는 같은 키로 재생하고, 업무 데이터는 바꾸지 않으며, 같은 키의 다른 본문은 409다 */
  async function expectInvalidBodyReplayed(
    f: AuthenticatedOrder,
    command: unknown,
    valid: object,
  ) {
    const before = await state(f);
    const key = randomUUID();
    const first = await send(f, command, key);
    expectPaymentError(first, 400, 'VALIDATION_FAILED');
    const replay = await send(f, command, key);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await state(f)).toEqual(before);
    expectPaymentError(
      await send(f, valid, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
  }
  /** JSON 파서가 거절한 원시값은 멱등성 기록도 남기지 않아 같은 키를 다시 쓸 수 있다 */
  async function expectRawJsonRejected(
    f: AuthenticatedOrder,
    command: unknown,
    valid: object,
  ) {
    const before = await state(f);
    const key = randomUUID();
    expectPaymentError(await send(f, command, key), 400, 'VALIDATION_FAILED');
    expect(await state(f)).toEqual(before);
    expect(await keyRows(f, key)).toEqual([]);
    await send(f, valid, key).expect(201);
  }
  /** 결제 상태를 바꿔 둔 주문은 409로 거절하고 업무 데이터를 바꾸지 않는다 */
  async function expectPaymentStatusRejected(
    f: AuthenticatedOrder,
    paymentStatus: typeof s.orders.$inferSelect.paymentStatus,
    valid: object,
    code: string,
  ) {
    await context()
      .db.update(s.orders)
      .set({ paymentStatus })
      .where(eq(s.orders.id, f.orderId));
    const before = await state(f);
    expectPaymentError(await send(f, valid), 409, code);
    expect(await state(f)).toEqual(before);
  }
  /**
   * 같은 키·같은 본문은 최초 응답을 그대로 재생하고 업무 데이터를 바꾸지 않으며,
   * 같은 키·다른 본문은 409로 거절한다. 이어지는 확인에 쓸 키와 처리 직후 상태를 돌려준다
   */
  async function expectReplayedThenKeyReused(
    f: AuthenticatedOrder,
    valid: Record<string, unknown>,
  ) {
    const key = randomUUID();
    const first = await send(f, valid, key).expect(201);
    const before = await state(f);
    const replay = await send(f, valid, key).expect(201);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await state(f)).toEqual(before);
    expectPaymentError(
      await send(f, { ...valid, memo: '다른 내용' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    return { key, before };
  }
  return {
    url,
    send,
    state,
    keyRows,
    expectAmountMismatch,
    expectInvalidBodyReplayed,
    expectRawJsonRejected,
    expectPaymentStatusRejected,
    expectReplayedThenKeyReused,
  };
}

/** 결제 확인·환불 완료가 함께 거절하는 금액·수단 본문 (날짜 필드는 각 시험이 더한다) */
export function invalidAmountAndMethodBodies(body: object): unknown[] {
  return [
    [],
    {},
    { ...body, amountKrw: 0 },
    { ...body, amountKrw: -1 },
    { ...body, amountKrw: 29700.5 },
    { ...body, amountKrw: '29700' },
    { ...body, amountKrw: Number.MAX_SAFE_INTEGER + 1 },
    { ...body, amountKrw: null },
    { ...body, method: '' },
    { ...body, method: '   ' },
    { ...body, method: 'X'.repeat(41) },
    { ...body, method: null },
  ];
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
