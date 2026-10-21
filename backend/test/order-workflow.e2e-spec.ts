import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  buildOpenApiDocument,
  errorResponseSchema,
} from '../src/common/openapi';
import * as s from '../src/db/schema';
import { orderCreatedResponseSchema } from '../src/orders/order-creation.schema';
import { orderPaymentHistoryResponseSchema } from '../src/orders/order-payment-history.schema';
import { orderPaymentResponseSchema } from '../src/orders/order-payment.schema';
import { statusEventResponseSchema } from '../src/orders/orders.controller';
import {
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import type { OrderAuthHarness } from './support/order-auth.fixture';
import {
  startOrderWorkflow,
  workflowHistory,
  workflowPayment,
  workflowPaymentBody,
  workflowState,
  workflowStatus,
  withWorkflowWriteFailure,
} from './support/order-workflow.fixture';
import type { OrderWorkflow } from './support/order-workflow.fixture';

let harness: OrderAuthHarness;

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}

async function review(flow: OrderWorkflow) {
  const response = await workflowStatus(
    harness,
    flow,
    'REVIEWING',
    flow.keys.review,
  ).expect(201);
  return statusEventResponseSchema.parse(response.body);
}

async function pay(flow: OrderWorkflow) {
  const response = await workflowPayment(harness, flow).expect(201);
  return orderPaymentResponseSchema.parse(response.body);
}

async function queue(flow: OrderWorkflow) {
  const response = await workflowStatus(
    harness,
    flow,
    'QUEUED',
    flow.keys.queue,
  ).expect(201);
  return statusEventResponseSchema.parse(response.body);
}

async function expectQueuedOnce(flow: OrderWorkflow) {
  const state = await workflowState(harness, flow);
  expect(state.order).toMatchObject({
    status: 'QUEUED',
    paymentStatus: 'PAID',
  });
  expect(state.order.productionStartedAt).not.toBeNull();
  expect(state.order.printingStartedAt).toBeNull();
  expect(state.quote?.status).toBe('ACCEPTED');
  expect(state.payments).toHaveLength(1);
  expect(state.payments[0]).toMatchObject({
    amountKrw: flow.created.chargeAmount,
    purpose: 'ORDER',
    provider: 'MANUAL',
    status: 'SUCCEEDED',
  });
  expect(
    state.events.map((e) => ({
      seq: e.seq,
      to: e.toStatus,
      applied: e.applied,
    })),
  ).toEqual([
    { seq: 1, to: 'RECEIVED', applied: true },
    { seq: 2, to: 'REVIEWING', applied: true },
    { seq: 3, to: 'QUEUED', applied: true },
  ]);
  expect(state.notifications.map((n) => n.template)).toEqual([
    'ORDER_RECEIVED',
    'PAYMENT_CONFIRMED',
  ]);
  const history = orderPaymentHistoryResponseSchema.parse(
    (await workflowHistory(harness, flow).expect(200)).body,
  );
  expect(history.total).toBe(1);
  expect(history.items[0]?.amountKrw).toBe(flow.created.chargeAmount);
  return state;
}

describe('Jira 101 주문→검토→수동 결제→제작 대기 통합', () => {
  beforeAll(async () => {
    harness = await createOrderAuthHarness();
    harness.app.useLogger(false);
  }, 30000);
  beforeEach(async () => {
    await harness.db.delete(s.rateLimitCounters);
  });
  afterAll(async () => {
    await harness?.close();
  });

  it.each([
    { role: 'OPERATOR', warn: false },
    { role: 'ADMIN', warn: true },
  ] as const)(
    '$role의 실제 전체 흐름과 WARN=$warn 스냅샷 보존',
    async ({ role, warn }) => {
      const flow = await startOrderWorkflow(harness, role, warn);
      const initial = await workflowState(harness, flow);
      expect(initial.order).toMatchObject({
        status: 'RECEIVED',
        paymentStatus: 'UNPAID',
      });
      expect(initial.payments).toEqual([]);
      if (warn) {
        expect(initial.order.dfmWarnAcknowledgedAt).not.toBeNull();
        expect(initial.items[0]?.acknowledgedWarnRules).toEqual(['MIN_WALL']);
      }
      const reviewed = await review(flow);
      expect(reviewed.toStatus).toBe('REVIEWING');
      expect((await workflowState(harness, flow)).order.paymentStatus).toBe(
        'UNPAID',
      );
      const confirmed = await pay(flow);
      expect(confirmed.status).toBe('REVIEWING');
      const paid = await workflowState(harness, flow);
      expect(paid.order.productionStartedAt).toBeNull();
      expect(paid.events).toHaveLength(2);
      expect(paid.order.status).toBe('REVIEWING');
      await queue(flow);
      const final = await expectQueuedOnce(flow);
      expect(final.items).toEqual(initial.items);
      expect(final.order.dfmWarnAcknowledgedAt).toEqual(
        initial.order.dfmWarnAcknowledgedAt,
      );
      expect(final.order.totalKrw + final.order.vatKrw).toBe(
        flow.created.chargeAmount,
      );
      const staffHistory = orderPaymentHistoryResponseSchema.parse(
        (
          await workflowHistory(harness, flow, flow.staff.authorization).expect(
            200,
          )
        ).body,
      );
      expect(staffHistory.items[0]).toHaveProperty('memo');
      const beforeRead = await workflowState(harness, flow);
      await workflowHistory(harness, flow).expect(200);
      expect(await workflowState(harness, flow)).toEqual(beforeRead);
    },
  );

  it('접수 상태에서 입금을 확인해도 검토 생략은 차단하고 검토 후 같은 큐 키로 재시도한다', async () => {
    const flow = await startOrderWorkflow(harness);
    expect((await pay(flow)).status).toBe('RECEIVED');
    expectError(
      await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
      409,
      'INVALID_STATUS_TRANSITION',
    );
    expect((await workflowState(harness, flow)).events).toHaveLength(1);
    await review(flow);
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('미결제 큐 이동·잘못된 입금액은 저장 없이 실패하고 수정된 요청으로 복구한다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    const before = await workflowState(harness, flow);
    expectError(
      await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
      409,
      'PAYMENT_REQUIRED',
    );
    const wrong = await request(harness.app.getHttpServer())
      .post(`/api/v1/orders/${flow.orderNo}/payments/confirm`)
      .set('Authorization', flow.staff.authorization)
      .set('Idempotency-Key', flow.keys.payment)
      .send({
        ...workflowPaymentBody(flow),
        amountKrw: flow.created.chargeAmount - 1,
      });
    expectError(wrong, 400, 'PAYMENT_AMOUNT_MISMATCH');
    expect(await workflowState(harness, flow)).toEqual(before);
    expect(
      orderPaymentHistoryResponseSchema.parse(
        (await workflowHistory(harness, flow).expect(200)).body,
      ).total,
    ).toBe(0);
    await pay(flow);
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('동작별로 키를 구분하며 같은 직원의 검토 키를 결제·큐 이동에 재사용하지 못한다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    expectError(
      await workflowPayment(harness, flow, flow.keys.review),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    await pay(flow);
    expectError(
      await workflowStatus(harness, flow, 'QUEUED', flow.keys.review),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(
      await workflowStatus(harness, flow, 'QUEUED', flow.keys.payment),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('제작 대기 후 과거 성공 요청이 지연 재전송돼도 DB 상태·금액·이력은 되돌아가지 않는다', async () => {
    const flow = await startOrderWorkflow(harness);
    const reviewed = await review(flow);
    const confirmed = await pay(flow);
    const queued = await queue(flow);
    const before = await expectQueuedOnce(flow);
    const createReplay = await request(harness.app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', flow.customer.authorization)
      .set('Idempotency-Key', flow.keys.create)
      .send(flow.createBody)
      .expect(201);
    expect(orderCreatedResponseSchema.parse(createReplay.body)).toEqual(
      flow.created,
    );
    const reviewReplay = await workflowStatus(
      harness,
      flow,
      'REVIEWING',
      flow.keys.review,
    ).expect(201);
    const paymentReplay = await workflowPayment(harness, flow).expect(201);
    const queueReplay = await workflowStatus(
      harness,
      flow,
      'QUEUED',
      flow.keys.queue,
    ).expect(201);
    expect(statusEventResponseSchema.parse(reviewReplay.body)).toEqual(
      reviewed,
    );
    expect(orderPaymentResponseSchema.parse(paymentReplay.body)).toEqual(
      confirmed,
    );
    expect(statusEventResponseSchema.parse(queueReplay.body)).toEqual(queued);
    for (const response of [
      createReplay,
      reviewReplay,
      paymentReplay,
      queueReplay,
    ]) {
      expect(response.headers['idempotent-replayed']).toBe('true');
    }
    const changedPayment = await request(harness.app.getHttpServer())
      .post(`/api/v1/orders/${flow.orderNo}/payments/confirm`)
      .set('Authorization', flow.staff.authorization)
      .set('Idempotency-Key', flow.keys.payment)
      .send({ ...workflowPaymentBody(flow), memo: '다른 요청 내용' });
    expectError(changedPayment, 409, 'IDEMPOTENCY_KEY_REUSED');
    expect(await workflowState(harness, flow)).toEqual(before);
  });

  it('새 키로 반복한 상태 보고만 DUPLICATE 이벤트로 남고 주문·결제는 늘어나지 않는다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    const duplicateReview = await workflowStatus(
      harness,
      flow,
      'REVIEWING',
      randomUUID(),
    ).expect(200);
    expect(statusEventResponseSchema.parse(duplicateReview.body)).toMatchObject(
      { seq: 3, applied: false, notAppliedReason: 'DUPLICATE' },
    );
    await pay(flow);
    expectError(
      await workflowPayment(harness, flow, randomUUID()),
      409,
      'PAYMENT_ALREADY_CONFIRMED',
    );
    const anotherCreate = await request(harness.app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', flow.customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send(flow.createBody);
    expectError(anotherCreate, 409, 'QUOTE_NOT_PURCHASABLE');
    await queue(flow);
    const queued = await workflowState(harness, flow);
    const duplicateQueue = await workflowStatus(
      harness,
      flow,
      'QUEUED',
      randomUUID(),
    ).expect(200);
    expect(statusEventResponseSchema.parse(duplicateQueue.body)).toMatchObject({
      seq: 5,
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });
    const final = await workflowState(harness, flow);
    expect(final.order).toEqual(queued.order);
    expect(final.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(
      final.events.filter((e) => e.applied).map((e) => e.toStatus),
    ).toEqual(['RECEIVED', 'REVIEWING', 'QUEUED']);
    expect(final.payments).toHaveLength(1);
  });

  it('결제 확인과 큐 이동이 동시에 도착해도 결제 전 제작 투입이 발생하지 않는다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    const [payment, queued] = await Promise.all([
      workflowPayment(harness, flow),
      workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
    ]);
    expect(payment.status).toBe(201);
    if (queued.status !== 201) expectError(queued, 409, 'PAYMENT_REQUIRED');
    // 먼저 거절됐으면 다시 판단하고, 먼저 성공했으면 최초 응답을 재생한다.
    await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue).expect(201);
    const final = await expectQueuedOnce(flow);
    expect(final.order.productionStartedAt?.getTime()).toBeGreaterThanOrEqual(
      final.payments[0]!.createdAt.getTime(),
    );
  });

  it('다른 직원들의 결제 확인과 제작 대기 요청이 경합해도 결제는 한 건이다', async () => {
    const flow = await startOrderWorkflow(harness);
    const other = await registerAndLogin(harness, 'ADMIN');
    await review(flow);
    const responses = await Promise.all([
      workflowPayment(harness, flow),
      workflowPayment(harness, flow, randomUUID(), other.authorization),
      workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
    ]);
    const paymentResponses = responses.slice(0, 2);
    expect(paymentResponses.filter((r) => r.status === 201)).toHaveLength(1);
    for (const response of paymentResponses.filter((r) => r.status !== 201))
      expectError(response, 409, 'PAYMENT_ALREADY_CONFIRMED');
    if (responses[2]?.status !== 201)
      expectError(responses[2], 409, 'PAYMENT_REQUIRED');
    await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue).expect(201);
    await expectQueuedOnce(flow);
  });

  it('결제 저장 실패는 조회·제작 허용에도 반영되지 않고 같은 키로 복구된다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    const before = await workflowState(harness, flow);
    await withWorkflowWriteFailure(harness, flow, 'notifications', async () => {
      expectError(await workflowPayment(harness, flow), 500, 'INTERNAL_ERROR');
      expect(await workflowState(harness, flow)).toEqual(before);
      expect(
        orderPaymentHistoryResponseSchema.parse(
          (await workflowHistory(harness, flow).expect(200)).body,
        ).total,
      ).toBe(0);
      expectError(
        await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
        409,
        'PAYMENT_REQUIRED',
      );
    });
    await pay(flow);
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('결제 성공 뒤 큐 저장이 실패해도 결제는 유지되며 큐 동작만 재시도한다', async () => {
    const flow = await startOrderWorkflow(harness);
    await review(flow);
    await pay(flow);
    const before = await workflowState(harness, flow);
    await withWorkflowWriteFailure(
      harness,
      flow,
      'order_status_events',
      async () => {
        expectError(
          await workflowStatus(harness, flow, 'QUEUED', flow.keys.queue),
          500,
          'INTERNAL_ERROR',
        );
        expect(await workflowState(harness, flow)).toEqual(before);
        expect(
          orderPaymentHistoryResponseSchema.parse(
            (await workflowHistory(harness, flow).expect(200)).body,
          ).total,
        ).toBe(1);
      },
    );
    expectError(
      await workflowPayment(harness, flow, randomUUID()),
      409,
      'PAYMENT_ALREADY_CONFIRMED',
    );
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('고객 토큰을 직원 동작에 잘못 연결해도 상태가 변하지 않고 올바른 직원으로 이어 갈 수 있다', async () => {
    const flow = await startOrderWorkflow(harness);
    const before = await workflowState(harness, flow);
    expectError(
      await workflowStatus(
        harness,
        flow,
        'REVIEWING',
        flow.keys.review,
        flow.customer.authorization,
      ),
      403,
      'FORBIDDEN',
    );
    expectError(
      await workflowPayment(
        harness,
        flow,
        flow.keys.payment,
        flow.customer.authorization,
      ),
      403,
      'FORBIDDEN',
    );
    expect(await workflowState(harness, flow)).toEqual(before);
    await review(flow);
    await pay(flow);
    await queue(flow);
    await expectQueuedOnce(flow);
  });

  it('인계에 사용하는 모든 HTTP 경로가 OpenAPI의 요청·응답 계약과 연결된다', () => {
    const doc = buildOpenApiDocument(harness.app);
    for (const path of [
      '/api/v1/orders',
      '/api/v1/orders/{orderNo}/status-events',
      '/api/v1/orders/{orderNo}/payments/confirm',
    ]) {
      expect(doc.paths[path]?.post?.requestBody).toBeDefined();
      expect(doc.paths[path]?.post?.responses['201']).toHaveProperty([
        'content',
        'application/json',
        'schema',
      ]);
    }
    expect(
      doc.paths['/api/v1/orders/{orderNo}/payments']?.get?.responses['200'],
    ).toHaveProperty(['content', 'application/json', 'schema']);
  });
});
