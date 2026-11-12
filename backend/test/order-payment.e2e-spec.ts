import {
  createOrderPaymentTestTools,
  expectPaymentError as expectError,
  orderPaymentMutationContractTests,
} from './support/order-payment-test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  AccessTokenOrderAuthentication,
  OrderAuthentication,
} from '../src/orders/order-authentication';
import { IdempotencyService } from '../src/common/idempotency.service';
import {
  buildOpenApiDocument,
  errorResponseSchema,
} from '../src/common/openapi';
import * as s from '../src/db/schema';
import { orderPaymentResponseSchema } from '../src/orders/order-payment.schema';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  registerAndLogin,
  transition,
} from './support/order-auth.fixture';
import { expectMailable } from './support/notification-render';
import type { OrderAuthHarness } from './support/order-auth.fixture';

let context: OrderAuthHarness;

const body = () => ({
  amountKrw: 29700,
  method: 'BANK_TRANSFER',
  paidAt: '2026-10-20T01:30:00Z',
});

const fixture = (role: 'OPERATOR' | 'ADMIN' = 'OPERATOR') =>
  authenticatedOrder(context, 'REVIEWING', role);

const tools = createOrderPaymentTestTools(() => context, 'confirm');
const { url, send, state, keyRows: keyRow } = tools;

describe('Jira 99 수동 결제 확인 — 실제 JWT·PostgreSQL·HTTP', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness();
    context.app.useLogger(false);
  }, 30000);

  beforeEach(async () => {
    // 일회용 DB의 가입 제한 카운터만 초기화한다. 실제 인증·결제 로직은 대체하지 않는다.
    await context.db.delete(s.rateLimitCounters);
  });

  afterAll(async () => {
    await context?.close();
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 결제 기록·PAID·알림을 저장하고 주문 상태·가격·이력은 유지한다',
    async (role) => {
      const f = await fixture(role);
      const before = await state(f);
      const response = await send(f, {
        ...body(),
        memo: '입금 내역 대조 완료',
        provider: 'PG',
        confirmedBy: f.customer.user.id,
        paymentStatus: 'REFUNDED',
        status: 'QUEUED',
      }).expect(201);
      const result = orderPaymentResponseSchema.parse(response.body);
      expect(result).toMatchObject({
        orderNo: f.orderNo,
        status: 'RECEIVED',
        paymentStatus: 'PAID',
        currency: 'KRW',
        amountKrw: 29700,
        method: body().method,
        paidAt: '2026-10-20T01:30:00.000Z',
      });
      expect(response.body).not.toHaveProperty('id');
      expect(result.confirmedAt).not.toBe(result.paidAt);
      const after = await state(f);
      expect(after.order).toEqual({
        ...before.order,
        paymentStatus: 'PAID',
        updatedAt: new Date(result.confirmedAt),
      });
      expect(after.events).toEqual(before.events);
      expect(after.payments).toHaveLength(1);
      expect(after.payments[0]).toMatchObject({
        kind: 'PAYMENT',
        purpose: 'ORDER',
        provider: 'MANUAL',
        status: 'SUCCEEDED',
        amountKrw: 29700,
        currency: 'KRW',
        confirmedBy: f.staff.user.id,
        memo: '입금 내역 대조 완료',
        occurredAt: new Date(result.paidAt),
        createdAt: new Date(result.confirmedAt),
      });
      expect(after.payments[0]?.id).toMatch(/^[\da-f-]{14}7[\da-f-]{21}$/);
      expect(after.notifications).toHaveLength(before.notifications.length + 1);
      expect(
        after.notifications.find((n) => n.template === 'PAYMENT_CONFIRMED'),
      ).toMatchObject({
        userId: f.customer.user.id,
        recipientEmail: f.customer.user.email,
        status: 'PENDING',
        dedupeKey: `PAYMENT:${after.payments[0]?.id}`,
      });
      await expectMailable(context.db, after.notifications); // Jira 131
    },
  );

  describe('결제 확인 뒤 자동 제작 대기 (ORDER.auto_queue_on_paid, S15P31D110-282)', () => {
    const setAutoQueue = (on: boolean) =>
      context.db
        .insert(s.policySettings)
        .values({ key: 'ORDER', value: { auto_queue_on_paid: on } })
        .onConflictDoUpdate({
          target: s.policySettings.key,
          set: { value: { auto_queue_on_paid: on } },
        });
    afterEach(() => setAutoQueue(false));

    it('켜져 있으면 RECEIVED 주문을 시스템이 REVIEWING을 거쳐 QUEUED로 넘긴다', async () => {
      await setAutoQueue(true);
      const f = await fixture();
      const before = await state(f);
      const response = await send(f, body()).expect(201);
      expect(orderPaymentResponseSchema.parse(response.body).status).toBe(
        'QUEUED',
      );
      const after = await state(f);
      expect(after.order).toMatchObject({
        status: 'QUEUED',
        paymentStatus: 'PAID',
      });
      expect(after.order?.productionStartedAt).not.toBeNull();
      expect(after.events.slice(before.events.length)).toMatchObject([
        {
          fromStatus: 'RECEIVED',
          toStatus: 'REVIEWING',
          applied: true,
          actorType: 'SYSTEM',
          actorUserId: null,
        },
        {
          fromStatus: 'REVIEWING',
          toStatus: 'QUEUED',
          applied: true,
          actorType: 'SYSTEM',
          actorUserId: null,
        },
      ]);
    });

    it('이미 REVIEWING이면 QUEUED 이벤트 하나만 남긴다', async () => {
      await setAutoQueue(true);
      const f = await fixture();
      await transition(context, f, f.staff.authorization).expect(201);
      const before = await state(f);
      await send(f, body()).expect(201);
      const after = await state(f);
      expect(after.order?.status).toBe('QUEUED');
      expect(after.events.slice(before.events.length)).toMatchObject([
        { fromStatus: 'REVIEWING', toStatus: 'QUEUED', actorType: 'SYSTEM' },
      ]);
    });

    it.each([
      ['설정이 꺼져 있으면', false, () => Promise.resolve()],
      [
        '주문에 검토 표시가 있으면',
        true,
        async (f: Awaited<ReturnType<typeof fixture>>) => {
          await context.db
            .update(s.orders)
            .set({ reviewFlags: ['DUE_DATE_AT_RISK'] })
            .where(eq(s.orders.id, f.orderId));
        },
      ],
      [
        '견적이 검토를 거쳤으면',
        true,
        async (f: Awaited<ReturnType<typeof fixture>>) => {
          const [order] = await context.db
            .select()
            .from(s.orders)
            .where(eq(s.orders.id, f.orderId));
          await context.db.insert(s.reviewTasks).values({
            id: randomUUID(),
            publicId: `rvw_${randomUUID().slice(0, 8)}`,
            quoteId: order!.quoteId,
            quoteRevisionId: order!.quoteRevisionId,
            status: 'APPROVED',
            reasons: [{ code: 'HIGH_AMOUNT' }],
          });
        },
      ],
    ])('%s 그대로 둔다', async (_label, on, prepare) => {
      await setAutoQueue(on);
      const f = await fixture();
      await prepare(f);
      const before = await state(f);
      const response = await send(f, body()).expect(201);
      expect(orderPaymentResponseSchema.parse(response.body).status).toBe(
        'RECEIVED',
      );
      const after = await state(f);
      expect(after.order?.status).toBe('RECEIVED');
      expect(after.order?.productionStartedAt).toBeNull();
      expect(after.events).toEqual(before.events);
    });
  });

  it('명시적 ORDER·공백 제거와 검토 상태 유지', async () => {
    const f = await fixture();
    await transition(context, f, f.staff.authorization).expect(201);
    const before = await state(f);
    const response = await send(f, {
      ...body(),
      purpose: 'ORDER',
      method: '  BANK_TRANSFER  ',
    }).expect(201);
    expect(orderPaymentResponseSchema.parse(response.body).status).toBe(
      'REVIEWING',
    );
    const after = await state(f);
    expect(after.order?.productionStartedAt).toBeNull();
    expect(after.order?.statusOccurredAt).toEqual(
      before.order?.statusOccurredAt,
    );
    expect(after.payments[0]?.method).toBe('BANK_TRANSFER');
    expect(after.events).toEqual(before.events);
  });

  it.each([29699, 29701, 27000])(
    '청구액과 다른 %i원을 거절한다',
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
      expect(await keyRow(f, key)).toEqual([]);
      // 금액 불일치는 본문 형식 오류가 아니므로 키를 다시 사용할 수 있다.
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
    { ...body(), paidAt: 'not-a-date' },
    { ...body(), paidAt: '2026-02-30T01:30:00Z' },
    { ...body(), paidAt: '2026-10-20T01:30:00' },
    { ...body(), paidAt: null },
    { ...body(), purpose: 'OTHER' },
    { ...body(), purpose: null },
    { ...body(), memo: 123 },
  ])(
    '잘못된 본문 %j를 거절하고 업무 데이터를 바꾸지 않는다',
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
    'JSON 파서가 거절한 원시값 %j는 결제·멱등성 기록을 남기지 않는다',
    async (command) => {
      const f = await fixture();
      const before = await state(f);
      const key = randomUUID();
      expectError(await send(f, command, key), 400, 'VALIDATION_FAILED');
      expect(await state(f)).toEqual(before);
      expect(await keyRow(f, key)).toEqual([]);
      await send(f, body(), key).expect(201);
    },
  );

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s 주문은 확인할 수 없다',
    async (status) => {
      const f = await fixture();
      await context.db
        .update(s.orders)
        .set({ status })
        .where(eq(s.orders.id, f.orderId));
      const before = await state(f);
      expectError(await send(f, body()), 409, 'INVALID_STATUS_TRANSITION');
      expect(await state(f)).toEqual(before);
    },
  );

  it.each(['PAID', 'REFUND_REQUESTED', 'REFUNDED'] as const)(
    '%s 결제 상태를 덮어쓰지 않는다',
    async (paymentStatus) => {
      const f = await fixture();
      await context.db
        .update(s.orders)
        .set({ paymentStatus })
        .where(eq(s.orders.id, f.orderId));
      const before = await state(f);
      expectError(await send(f, body()), 409, 'PAYMENT_ALREADY_CONFIRMED');
      expect(await state(f)).toEqual(before);
    },
  );

  it('같은 키는 최초 응답만 재생하고 다른 내용은 거절한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, body(), key).expect(201);
    const before = await state(f);
    const replay = await send(f, body(), key).expect(201);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await state(f)).toEqual(before);
    expectError(
      await send(f, { ...body(), memo: '다른 내용' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(
      await send(f, body(), randomUUID()),
      409,
      'PAYMENT_ALREADY_CONFIRMED',
    );
    expectError(await send(f, body()), 409, 'PAYMENT_ALREADY_CONFIRMED');
    expect(await state(f)).toEqual(before);
  });

  it('멱등성 키는 사용자별로 구분하고 키가 같아도 같은 주문을 다시 결제하지 않는다', async () => {
    const f = await fixture();
    const other = await registerAndLogin(context, 'ADMIN');
    const key = randomUUID();
    await send(f, body(), key).expect(201);
    const before = await state(f);
    expectError(
      await send(f, body(), key, other.authorization),
      409,
      'PAYMENT_ALREADY_CONFIRMED',
    );
    expect(await state(f)).toEqual(before);
  });

  it.each([false, true])(
    '같은 주문의 동시 확인은 1건만 저장한다 (키 동일=%s)',
    async (sameKey) => {
      const f = await fixture();
      const key = randomUUID();
      const results = await Promise.all([
        send(f, body(), key),
        send(f, body(), sameKey ? key : randomUUID()),
      ]);
      expect(results.some((r) => r.status === 201)).toBe(true);
      for (const result of results) {
        expect([201, 409]).toContain(result.status);
        if (result.status === 409) {
          expect([
            'IDEMPOTENCY_KEY_IN_PROGRESS',
            'PAYMENT_ALREADY_CONFIRMED',
          ]).toContain(errorResponseSchema.parse(result.body).error.code);
        }
      }
      const after = await state(f);
      expect(after.payments).toHaveLength(1);
      expect(
        after.notifications.filter((n) => n.template === 'PAYMENT_CONFIRMED'),
      ).toHaveLength(1);
    },
  );

  it('고객·미인증·잘못된 토큰은 결제를 변경할 수 없다', async () => {
    const f = await fixture();
    const before = await state(f);
    expectError(
      await send(f, body(), undefined, f.customer.authorization),
      403,
      'FORBIDDEN',
    );
    expectError(
      await send(f, body(), undefined, 'Bearer broken'),
      401,
      'UNAUTHORIZED',
    );
    expectError(
      await request(context.app.getHttpServer()).post(url(f)).send(body()),
      401,
      'LOGIN_REQUIRED',
    );
    expectError(
      await send(f, body(), undefined, 'Bearer svc_invalid'),
      401,
      'UNAUTHORIZED',
    );
    expect(await state(f)).toEqual(before);
  });

  it('권한→주문 존재→키→본문 순서로 검증한다', async () => {
    const f = await fixture();
    const missing = { ...f, orderNo: 'ORD-000000-9999' };
    expectError(
      await send(missing, {}, undefined, f.customer.authorization),
      403,
      'FORBIDDEN',
    );
    expectError(await send(missing, {}, 'x'.repeat(129)), 404, 'NOT_FOUND');
    const invalidKey = await send(f, {}, 'x'.repeat(129));
    expectError(invalidKey, 400, 'VALIDATION_FAILED');
    expect(
      errorResponseSchema.parse(invalidKey.body).error.details,
    ).toMatchObject({
      fields: [{ path: 'Idempotency-Key' }],
    });
  });

  it('키 128자·결제 수단 40자 경계를 허용한다', async () => {
    const f = await fixture();
    const response = await send(
      f,
      { ...body(), method: 'X'.repeat(40) },
      'K'.repeat(128),
    ).expect(201);
    expect(orderPaymentResponseSchema.parse(response.body).method).toHaveLength(
      40,
    );
  });

  it('DB의 청구액 합계를 정밀하게 표현할 수 없으면 변경 없이 중단한다', async () => {
    const f = await fixture();
    await context.db
      .update(s.orders)
      .set({ totalKrw: Number.MAX_SAFE_INTEGER, vatKrw: 1 })
      .where(eq(s.orders.id, f.orderId));
    const before = await state(f);
    expectError(await send(f, body()), 500, 'INTERNAL_ERROR');
    expect(await state(f)).toEqual(before);
  });

  it.each(['CANCELLED', 'PAID'] as const)(
    '최초 조회 후 %s가 된 주문은 잠금 아래 최신 상태로 거절한다',
    async (change) => {
      const f = await fixture();
      const idempotency = context.app.get(IdempotencyService);
      const execute = idempotency.execute.bind(idempotency);
      const spy = jest
        .spyOn(idempotency, 'execute')
        .mockImplementationOnce(async (req, work) => {
          const patch =
            change === 'CANCELLED'
              ? { status: change }
              : { paymentStatus: change };
          await context.db
            .update(s.orders)
            .set(patch)
            .where(eq(s.orders.id, f.orderId));
          return execute(req, work);
        });
      try {
        expectError(
          await send(f, body(), randomUUID()),
          409,
          change === 'CANCELLED'
            ? 'INVALID_STATUS_TRANSITION'
            : 'PAYMENT_ALREADY_CONFIRMED',
        );
        const after = await state(f);
        expect(after.payments).toEqual([]);
        expect(
          after.notifications.filter((n) => n.template === 'PAYMENT_CONFIRMED'),
        ).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('인증 후 쓰기 직전 강등되면 트랜잭션 안에서 차단한다', async () => {
    const f = await fixture();
    const before = await state(f);
    const idempotency = context.app.get(IdempotencyService);
    const execute = idempotency.execute.bind(idempotency);
    const spy = jest
      .spyOn(idempotency, 'execute')
      .mockImplementationOnce(async (req, work) => {
        await context.db
          .update(s.users)
          .set({ role: 'CUSTOMER' })
          .where(eq(s.users.id, f.staff.user.id));
        return execute(req, work);
      });
    try {
      expectError(await send(f, body(), randomUUID()), 401, 'UNAUTHORIZED');
      expect(await state(f)).toEqual(before);
    } finally {
      spy.mockRestore();
    }
  });

  orderPaymentMutationContractTests({
    context: () => context,
    fixture,
    body,
    tools,
    kind: 'PAYMENT',
  });

  it('실제 인증 어댑터와 OpenAPI 요청·응답·오류를 연결한다', () => {
    expect(context.app.get(OrderAuthentication)).toBeInstanceOf(
      AccessTokenOrderAuthentication,
    );
    const operation = buildOpenApiDocument(context.app).paths[
      '/api/v1/orders/{orderNo}/payments/confirm'
    ]?.post;
    expect(operation?.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { required: ['amountKrw', 'method', 'paidAt'] },
        },
      },
    });
    expect(operation?.responses['201']).toHaveProperty(
      ['content', 'application/json', 'schema', 'required'],
      expect.arrayContaining(['orderNo', 'paymentStatus', 'confirmedAt']),
    );
    for (const code of ['400', '401', '403', '404', '409'])
      expect(operation?.responses[code]).toBeDefined();
  });
});
