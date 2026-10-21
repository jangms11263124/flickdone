import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Pool } from 'pg';
import request from 'supertest';
import { PG_POOL } from '../../src/db/drizzle.module';
import * as s from '../../src/db/schema';
import { orderCreatedResponseSchema } from '../../src/orders/order-creation.schema';
import { registerAndLogin } from './order-auth.fixture';
import type { OrderAuthHarness } from './order-auth.fixture';
import { createOrderFixture } from './order-creation.fixture';

export type OrderWorkflow = Awaited<ReturnType<typeof startOrderWorkflow>>;

/** 확정 견적과 직원 역할만 준비한다. 주문 생성부터는 실제 로그인·HTTP를 사용한다. */
export async function startOrderWorkflow(
  harness: OrderAuthHarness,
  role: 'OPERATOR' | 'ADMIN' = 'OPERATOR',
  warn = false,
) {
  const customer = await registerAndLogin(harness);
  const staff = await registerAndLogin(harness, role);
  const quote = await createOrderFixture(harness.db, {
    owner: customer.user,
    warn,
  });
  const createBody = {
    ...quote.command,
    ...(warn ? { acknowledgeDfmWarnings: true } : {}),
  };
  const keys = {
    create: randomUUID(),
    review: randomUUID(),
    payment: randomUUID(),
    queue: randomUUID(),
  };
  const response = await request(harness.app.getHttpServer())
    .post('/api/v1/orders')
    .set('Authorization', customer.authorization)
    .set('Idempotency-Key', keys.create)
    .send(createBody)
    .expect(201);
  const created = orderCreatedResponseSchema.parse(response.body);
  const [order] = await harness.db
    .select({ id: s.orders.id })
    .from(s.orders)
    .where(eq(s.orders.orderNo, created.orderNo));
  if (!order) throw new Error('주문 흐름 테스트의 생성 결과 없음');
  return {
    customer,
    staff,
    quote,
    createBody,
    keys,
    created,
    orderId: order.id,
    orderNo: created.orderNo,
  };
}

export function workflowPaymentBody(flow: OrderWorkflow) {
  return {
    amountKrw: flow.created.chargeAmount,
    method: 'BANK_TRANSFER',
    paidAt: '2026-10-20T01:00:00Z',
    purpose: 'ORDER',
  };
}

export function workflowStatus(
  harness: OrderAuthHarness,
  flow: OrderWorkflow,
  toStatus: 'REVIEWING' | 'QUEUED',
  key: string,
  authorization = flow.staff.authorization,
) {
  return request(harness.app.getHttpServer())
    .post(`/api/v1/orders/${flow.orderNo}/status-events`)
    .set('Authorization', authorization)
    .set('Idempotency-Key', key)
    .send({ toStatus });
}

export function workflowPayment(
  harness: OrderAuthHarness,
  flow: OrderWorkflow,
  key = flow.keys.payment,
  authorization = flow.staff.authorization,
) {
  return request(harness.app.getHttpServer())
    .post(`/api/v1/orders/${flow.orderNo}/payments/confirm`)
    .set('Authorization', authorization)
    .set('Idempotency-Key', key)
    .send(workflowPaymentBody(flow));
}

export function workflowHistory(
  harness: OrderAuthHarness,
  flow: OrderWorkflow,
  authorization = flow.customer.authorization,
) {
  return request(harness.app.getHttpServer())
    .get(`/api/v1/orders/${flow.orderNo}/payments`)
    .set('Authorization', authorization);
}

export async function workflowState(
  harness: OrderAuthHarness,
  flow: OrderWorkflow,
) {
  const [order] = await harness.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, flow.orderId));
  if (!order) throw new Error('주문 흐름 테스트의 주문 없음');
  const [quote] = await harness.db
    .select()
    .from(s.quotes)
    .where(eq(s.quotes.id, flow.quote.quote.id));
  const items = await harness.db
    .select()
    .from(s.orderItems)
    .where(eq(s.orderItems.orderId, order.id))
    .orderBy(s.orderItems.itemNo);
  const events = await harness.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, order.id))
    .orderBy(s.orderStatusEvents.seq);
  const payments = await harness.db
    .select()
    .from(s.payments)
    .where(eq(s.payments.orderId, order.id))
    .orderBy(s.payments.id);
  const notifications = await harness.db
    .select()
    .from(s.notifications)
    .where(eq(s.notifications.orderId, order.id))
    .orderBy(s.notifications.id);
  const keys = await harness.db
    .select()
    .from(s.idempotencyKeys)
    .where(
      inArray(s.idempotencyKeys.scopeId, [
        flow.customer.user.id,
        flow.staff.user.id,
      ]),
    )
    .orderBy(s.idempotencyKeys.key);
  return { order, quote, items, events, payments, notifications, keys };
}

/** 실제 저장 실패를 주입한다. 대상 테이블은 고정값, 비교 값은 테스트가 생성한 UUID다. */
export async function withWorkflowWriteFailure(
  harness: OrderAuthHarness,
  flow: OrderWorkflow,
  table: 'notifications' | 'order_status_events',
  work: () => Promise<void>,
) {
  const pool = harness.app.get<Pool>(PG_POOL);
  const condition =
    table === 'notifications'
      ? "NEW.template = 'PAYMENT_CONFIRMED'"
      : "NEW.to_status = 'QUEUED'";
  await pool.query(
    `CREATE FUNCTION workflow_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.order_id::text = TG_ARGV[0] AND ${condition} THEN RAISE EXCEPTION 'workflow test write failure'; END IF; RETURN NEW; END $$`,
  );
  try {
    await pool.query(
      `CREATE TRIGGER workflow_test_fail BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION workflow_test_fail('${flow.orderId}')`,
    );
    try {
      await work();
    } finally {
      await pool.query(`DROP TRIGGER workflow_test_fail ON ${table}`);
    }
  } finally {
    await pool.query('DROP FUNCTION workflow_test_fail()');
  }
}
