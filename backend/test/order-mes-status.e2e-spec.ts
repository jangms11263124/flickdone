import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import request, { type Response } from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { orderListResponseSchema } from '../src/orders/order-query.schema';
import { statusEventResponseSchema } from '../src/orders/orders.controller';
import { renderMail } from './support/notification-render';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  createServiceClient,
  transition,
  type AuthenticatedOrder,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/**
 * -130 MES(서비스 토큰)의 상태 보고 (docs/api.md 7장 처리 순서·MES 요청 판정표, ERD 6.7·6.8).
 * 실제 인증·일회용 DB. 주문은 실제 API로 만들고 운영자가 제작 대기(QUEUED)까지 보낸다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;
const details = (res: Response) => (res.body as ErrorBody).error.details;
/** 지금부터 초 단위로 떨어진 시각. 보고 순서를 분명히 하려고 쓴다 */
const at = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();
/** DB에 기록된 시각에서 ms만큼 뒤. 서버는 DB 시계로 판정하므로 PC·Docker 시계가 어긋나도 순서가 맞는다 */
const plusMs = (base: Date, ms: number) =>
  new Date(base.getTime() + ms).toISOString();

describeIfDb('MES 상태 보고 (e2e)', () => {
  let context: OrderAuthHarness;
  let mes: Awaited<ReturnType<typeof createServiceClient>>;
  const http = () => request(context.app.getHttpServer());

  const report = (
    orderNo: string,
    body: Record<string, unknown>,
    {
      key = randomUUID(),
      authorization = mes.authorization,
    }: { key?: string | null; authorization?: string } = {},
  ) => {
    const pending = http()
      .post(`/api/v1/orders/${orderNo}/status-events`)
      .set('Authorization', authorization)
      .send(body);
    return key === null ? pending : pending.set('Idempotency-Key', key);
  };

  /** 운영자가 결제 확인까지 하고 제작 대기로 보낸 주문 */
  async function queued() {
    const f = await authenticatedOrder(context, 'QUEUED');
    await transition(context, f, f.staff.authorization, randomUUID()).expect(
      201,
    );
    return { ...f, items: await itemsOf(f.orderId) };
  }
  const itemsOf = (orderId: string) =>
    context.db
      .select()
      .from(s.orderItems)
      .where(eq(s.orderItems.orderId, orderId))
      .orderBy(asc(s.orderItems.itemNo));
  const orderRow = async (id: string) =>
    (await context.db.select().from(s.orders).where(eq(s.orders.id, id)))[0]!;
  const events = (orderId: string) =>
    context.db
      .select()
      .from(s.orderStatusEvents)
      .where(eq(s.orderStatusEvents.orderId, orderId))
      .orderBy(asc(s.orderStatusEvents.seq));
  const mails = async (userId: string) =>
    (
      await context.db
        .select({ template: s.notifications.template })
        .from(s.notifications)
        .where(eq(s.notifications.userId, userId))
    )
      .map((n) => n.template)
      .filter((t) => t.startsWith('ORDER_') && t !== 'ORDER_RECEIVED');
  const rollback = (f: AuthenticatedOrder, body: Record<string, unknown>) =>
    http()
      .post(`/api/v1/orders/${f.orderNo}/status-events`)
      .set('Authorization', f.staff.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({ toStatus: 'QUEUED', reason: '출력 실패', ...body });

  beforeAll(async () => {
    context = await createOrderAuthHarness();
    // 고객 귀책 되돌림이 새 납기를 계산할 때 쓴다
    await context.db
      .insert(s.policySettings)
      .values({ key: 'CALENDAR', value: { holidays: [] } })
      .onConflictDoNothing();
    mes = await createServiceClient(context, [
      'PRODUCTION_READ',
      'PRODUCTION_EVENT_WRITE',
      'SHIPMENT_WRITE',
    ]);
  }, 30_000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('PRINTING → COMPLETED → SHIPPED: 보고 시각으로 적용·기록하고, 같은 키는 처음 응답, 같은 상태는 DUPLICATE', async () => {
    const f = await queued();
    const printedAt = at(1);
    const key = randomUUID();
    const printing = await report(
      f.orderNo,
      { toStatus: 'PRINTING', occurredAt: printedAt, source: 'WEB' },
      { key },
    ).expect(201);
    expect(statusEventResponseSchema.parse(printing.body)).toMatchObject({
      fromStatus: 'QUEUED',
      toStatus: 'PRINTING',
      applied: true,
    });
    const replay = await report(
      f.orderNo,
      { toStatus: 'PRINTING', occurredAt: printedAt, source: 'WEB' },
      { key },
    ).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(printing.body);
    let order = await orderRow(f.orderId);
    expect(order.status).toBe('PRINTING');
    expect(order.statusOccurredAt.toISOString()).toBe(printedAt);
    expect(order.printingStartedAt?.toISOString()).toBe(printedAt);

    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: at(2),
    }).expect(201);
    await report(f.orderNo, { toStatus: 'SHIPPED', occurredAt: at(3) }).expect(
      201,
    );
    const duplicate = await report(f.orderNo, {
      toStatus: 'SHIPPED',
      occurredAt: at(4),
    }).expect(200);
    expect(duplicate.body).toMatchObject({
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });
    order = await orderRow(f.orderId);
    expect(order.status).toBe('SHIPPED');
    const mesEvents = (await events(f.orderId)).filter(
      (e) => e.source === 'MES',
    );
    expect(
      mesEvents.map((e) => [e.toStatus, e.applied, e.notAppliedReason]),
    ).toEqual([
      ['PRINTING', true, null],
      ['COMPLETED', true, null],
      ['SHIPPED', true, null],
      ['SHIPPED', false, 'DUPLICATE'],
    ]);
    // 출처는 서버가 정한다(본문의 source는 무시)
    expect(
      mesEvents.every(
        (e) =>
          e.actorType === 'EXTERNAL' &&
          e.serviceClientId === mes.client.id &&
          e.actorUserId === null,
      ),
    ).toBe(true);
    expect(mesEvents[0]!.occurredAt.toISOString()).toBe(printedAt);
    // 첫 PRINTING·첫 COMPLETED·SHIPPED만 알림 (DUPLICATE는 보내지 않음)
    expect(await mails(f.customer.user.id)).toEqual([
      'ORDER_PRINTING',
      'ORDER_COMPLETED',
      'ORDER_SHIPPED',
    ]);
  });

  it('시나리오 5: 되돌림 뒤 1차 출력의 늦은 PRINTING·COMPLETED는 LATE로 기록만, 2차는 정상 적용', async () => {
    const f = await queued();
    await report(f.orderNo, { toStatus: 'PRINTING', occurredAt: at(1) }).expect(
      201,
    );
    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: at(2),
    }).expect(201);
    const beforeRollback = at(2.5);
    await new Promise((resolve) => setTimeout(resolve, 3_100));
    await rollback(f, {
      itemNos: [f.items[0]!.itemNo],
      fault: 'COMPANY',
    }).expect(201);
    for (const toStatus of ['COMPLETED', 'PRINTING']) {
      const late = await report(f.orderNo, {
        toStatus,
        occurredAt: beforeRollback,
      }).expect(200);
      expect(late.body).toMatchObject({
        fromStatus: 'QUEUED',
        applied: false,
        notAppliedReason: 'LATE',
      });
    }
    let order = await orderRow(f.orderId);
    expect(order.status).toBe('QUEUED');
    expect(order.remakeCount).toBe(1);
    await report(f.orderNo, { toStatus: 'PRINTING', occurredAt: at(1) }).expect(
      201,
    );
    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: at(2),
    }).expect(201);
    await report(f.orderNo, { toStatus: 'SHIPPED', occurredAt: at(3) }).expect(
      201,
    );
    order = await orderRow(f.orderId);
    expect(order.status).toBe('SHIPPED');
    const [first] = await context.db
      .select({ remakeCount: s.orderItems.remakeCount })
      .from(s.orderItems)
      .where(
        and(
          eq(s.orderItems.orderId, f.orderId),
          eq(s.orderItems.itemNo, f.items[0]!.itemNo),
        ),
      );
    expect(first!.remakeCount).toBe(1);
    // 재제작의 PRINTING·COMPLETED는 다시 알리지 않는다
    expect(await mails(f.customer.user.id)).toEqual([
      'ORDER_PRINTING',
      'ORDER_COMPLETED',
      'ORDER_SHIPPED',
    ]);
  }, 30_000);

  it('시나리오 9: MES 스텁 시연 (결제 확인 → 대기 조회 → 출력·완료 → 같은 키 재전송 → 되돌림 → 늦은 완료 → 재출력 → 출고)', async () => {
    // ① 운영자가 검토·결제 확인(API)·제작 대기로 보낸다
    const f = await authenticatedOrder(context, 'REVIEWING');
    await transition(context, f, f.staff.authorization, randomUUID()).expect(
      201,
    );
    const { totalKrw, vatKrw } = await orderRow(f.orderId);
    await http()
      .post(`/api/v1/orders/${f.orderNo}/payments/confirm`)
      .set('Authorization', f.staff.authorization)
      .send({
        amountKrw: totalKrw + vatKrw,
        method: 'BANK_TRANSFER',
        paidAt: new Date().toISOString(),
      })
      .expect(201);
    await transition(
      context,
      { ...f, target: 'QUEUED' },
      f.staff.authorization,
      randomUUID(),
    ).expect(201);
    // ② 스텁의 제작 대기 조회
    const waiting = async () =>
      orderListResponseSchema
        .parse(
          (
            await http()
              .get('/api/v1/orders?status=QUEUED&size=100')
              .set('Authorization', mes.authorization)
              .expect(200)
          ).body,
        )
        .items.find((order) => order.orderNo === f.orderNo);
    expect(await waiting()).toMatchObject({ status: 'QUEUED', remakeCount: 0 });
    // ③ PRINTING → COMPLETED, ④ 같은 키·시각 재전송은 처음 응답
    const queuedAt = (await orderRow(f.orderId)).statusOccurredAt;
    await report(f.orderNo, {
      toStatus: 'PRINTING',
      occurredAt: plusMs(queuedAt, 1),
    }).expect(201);
    const completed = {
      toStatus: 'COMPLETED',
      occurredAt: plusMs(queuedAt, 2),
    };
    const key = randomUUID();
    const first = await report(f.orderNo, completed, { key }).expect(201);
    const replay = await report(f.orderNo, completed, { key }).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    // ⑤ 운영자 되돌림 (품목 01, 회사 귀책). 되돌아온 주문은 다시 대기 목록에 나온다
    const [item01] = await itemsOf(f.orderId);
    await rollback(f, { itemNos: [item01!.itemNo], fault: 'COMPANY' }).expect(
      201,
    );
    const rolledBackAt = (await orderRow(f.orderId)).statusOccurredAt;
    expect(rolledBackAt.getTime()).toBeGreaterThan(
      Date.parse(completed.occurredAt),
    );
    expect(await waiting()).toMatchObject({ status: 'QUEUED', remakeCount: 1 });
    // ⑥ 1차 출력의 COMPLETED(되돌림 이전 시각)를 새 키로 보내면 기록만
    const late = await report(f.orderNo, completed).expect(200);
    expect(late.body).toMatchObject({
      fromStatus: 'QUEUED',
      toStatus: 'COMPLETED',
      applied: false,
      notAppliedReason: 'LATE',
    });
    // ⑦ PRINTING → COMPLETED, ⑧ SHIPPED
    for (const [toStatus, ms] of [
      ['PRINTING', 1],
      ['COMPLETED', 2],
      ['SHIPPED', 3],
    ] as const)
      await report(f.orderNo, {
        toStatus,
        occurredAt: plusMs(rolledBackAt, ms),
      }).expect(201);
    const order = await orderRow(f.orderId);
    expect([order.status, order.remakeCount]).toEqual(['SHIPPED', 1]);
    expect((await itemsOf(f.orderId)).map((item) => item.remakeCount)).toEqual([
      1, 0,
    ]);
  }, 30_000);

  it('시나리오 13: 고객 귀책 재제작 청구 미납이면 PRINTING 409, 입금 확인 뒤 201', async () => {
    const f = await queued();
    await report(f.orderNo, { toStatus: 'PRINTING', occurredAt: at(1) }).expect(
      201,
    );
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await rollback(f, { fault: 'CUSTOMER', remakeChargeKrw: 30000 }).expect(
      201,
    );
    // 재제작 안내 알림에 새 예상 납기가 들어간다
    const [rollbackEvent] = (await events(f.orderId)).filter(
      (e) => e.isRollback,
    );
    const dueDate = rollbackEvent!.remakeDueDate!.toISOString().slice(0, 10);
    const [notice] = await context.db
      .select()
      .from(s.notifications)
      .where(
        and(
          eq(s.notifications.orderId, f.orderId),
          eq(s.notifications.template, 'ORDER_REMAKE_CHARGE'),
        ),
      );
    expect(
      (await renderMail(context.db, notice! /* NOSONAR 빼면 tsc 오류 */))?.text,
    ).toContain(`새 예상 납기: ${dueDate}`);
    const unpaid = await report(f.orderNo, {
      toStatus: 'PRINTING',
      occurredAt: at(1),
    }).expect(409);
    expect([code(unpaid), details(unpaid)]).toEqual([
      'PAYMENT_REQUIRED',
      { reason: 'REMAKE_CHARGE' },
    ]);
    await http()
      .post(`/api/v1/orders/${f.orderNo}/payments/confirm`)
      .set('Authorization', f.staff.authorization)
      .send({
        amountKrw: 33000,
        method: 'BANK_TRANSFER',
        paidAt: new Date().toISOString(),
        purpose: 'REMAKE',
      })
      .expect(201);
    await report(f.orderNo, { toStatus: 'PRINTING', occurredAt: at(2) }).expect(
      201,
    );
    const detail = await http()
      .get(`/api/v1/orders/${f.orderNo}`)
      .set('Authorization', f.staff.authorization)
      .expect(200);
    expect(detail.body).toMatchObject({
      status: 'PRINTING',
      remakeCharge: {
        totalKrw: 30000,
        vatKrw: 3000,
        paidKrw: 33000,
        pending: false,
        dueDate,
      },
    });
  }, 30_000);

  it('판정표 409: 되돌림 요청·앞 상태·끝난 상태에서 다른 상태, 제때 온 건너뛰기 / 늦은 건너뛰기는 LATE', async () => {
    const f = await queued();
    for (const toStatus of ['RECEIVED', 'REVIEWING', 'QUEUED'])
      expect(
        code(
          await report(f.orderNo, { toStatus, occurredAt: at(1) }).expect(409),
        ),
      ).toBe('INVALID_STATUS_TRANSITION');
    expect(
      code(
        await report(f.orderNo, {
          toStatus: 'COMPLETED',
          occurredAt: at(1),
        }).expect(409),
      ),
    ).toBe('INVALID_STATUS_TRANSITION');
    const queuedAt = (await orderRow(f.orderId)).statusOccurredAt;
    const lateSkip = await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: new Date(queuedAt.getTime() - 60_000).toISOString(),
    }).expect(200);
    expect(lateSkip.body).toMatchObject({ notAppliedReason: 'LATE' });
    await report(f.orderNo, { toStatus: 'PRINTING', occurredAt: at(1) }).expect(
      201,
    );
    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: at(2),
    }).expect(201);
    // 앞 상태는 시각과 상관없이 409
    for (const occurredAt of [at(3), at(-3600)])
      await report(f.orderNo, { toStatus: 'PRINTING', occurredAt }).expect(409);
    await report(f.orderNo, { toStatus: 'SHIPPED', occurredAt: at(3) }).expect(
      201,
    );
    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: at(4),
    }).expect(409);
    // 409는 기록을 남기지 않는다
    expect(
      (await events(f.orderId))
        .filter((e) => e.source === 'MES')
        .map((e) => e.toStatus),
    ).toEqual(['COMPLETED', 'PRINTING', 'COMPLETED', 'SHIPPED']);
  });

  it('시나리오 16: PRINTING 주문에 QUEUED, COMPLETED 주문에 과거 PRINTING은 시각과 상관없이 409, 이력·상태 그대로', async () => {
    const f = await queued();
    const queuedAt = (await orderRow(f.orderId)).statusOccurredAt;
    await report(f.orderNo, {
      toStatus: 'PRINTING',
      occurredAt: plusMs(queuedAt, 1),
    }).expect(201);
    for (const occurredAt of [at(1), at(-3600)])
      expect(
        code(
          await report(f.orderNo, { toStatus: 'QUEUED', occurredAt }).expect(
            409,
          ),
        ),
      ).toBe('INVALID_STATUS_TRANSITION');
    expect((await orderRow(f.orderId)).status).toBe('PRINTING');
    await report(f.orderNo, {
      toStatus: 'COMPLETED',
      occurredAt: plusMs(queuedAt, 2),
    }).expect(201);
    for (const occurredAt of [at(-3600), at(2)])
      expect(
        code(
          await report(f.orderNo, { toStatus: 'PRINTING', occurredAt }).expect(
            409,
          ),
        ),
      ).toBe('INVALID_STATUS_TRANSITION');
    expect((await orderRow(f.orderId)).status).toBe('COMPLETED');
    expect(
      (await events(f.orderId))
        .filter((e) => e.source === 'MES')
        .map((e) => e.toStatus),
    ).toEqual(['PRINTING', 'COMPLETED']);
  });

  it('범위·인증: 폐기·모르는 토큰 401, 취소·반려·모르는 상태 403, 쓰기 범위 없음 403, 범위에 없는 상태 403', async () => {
    const f = await queued();
    const body = { toStatus: 'PRINTING', occurredAt: at(1) };
    await report(f.orderNo, body, {
      authorization: 'Bearer svc_unknown_token_value',
    }).expect(401);
    const revoked = await createServiceClient(context, [
      'PRODUCTION_EVENT_WRITE',
    ]);
    await context.db
      .update(s.serviceClients)
      .set({ revokedAt: new Date() })
      .where(eq(s.serviceClients.id, revoked.client.id));
    await report(f.orderNo, body, {
      authorization: revoked.authorization,
    }).expect(401);
    for (const toStatus of ['CANCELLED', 'REJECTED', 'NOPE', undefined])
      expect(
        code(
          await report(f.orderNo, { toStatus, occurredAt: at(1) }).expect(403),
        ),
      ).toBe('FORBIDDEN');
    const reader = await createServiceClient(context, ['PRODUCTION_READ']);
    for (const toStatus of ['PRINTING', 'QUEUED'])
      await report(
        f.orderNo,
        { toStatus, occurredAt: at(1) },
        { authorization: reader.authorization },
      ).expect(403);
    const producer = await createServiceClient(context, [
      'PRODUCTION_EVENT_WRITE',
    ]);
    await report(
      f.orderNo,
      { toStatus: 'SHIPPED', occurredAt: at(1) },
      { authorization: producer.authorization },
    ).expect(403);
    const shipper = await createServiceClient(context, ['SHIPMENT_WRITE']);
    await report(f.orderNo, body, {
      authorization: shipper.authorization,
    }).expect(403);
    // 거부된 요청은 기록을 남기지 않는다
    expect((await events(f.orderId)).filter((e) => e.source === 'MES')).toEqual(
      [],
    );
  });

  it('조회 범위 404·멱등성 키 필수 400·occurredAt 없음·형식·5분 넘게 미래 400', async () => {
    const f = await queued();
    const received = await authenticatedOrder(context, 'REVIEWING');
    await report(received.orderNo, {
      toStatus: 'PRINTING',
      occurredAt: at(1),
    }).expect(404);
    await report('ORD-000000-0000', {
      toStatus: 'PRINTING',
      occurredAt: at(1),
    }).expect(404);
    expect(
      code(
        await report(
          f.orderNo,
          { toStatus: 'PRINTING', occurredAt: at(1) },
          { key: null },
        ).expect(400),
      ),
    ).toBe('IDEMPOTENCY_KEY_REQUIRED');
    for (const occurredAt of [undefined, '어제', '2026-11-05', at(6 * 60)])
      expect(
        code(
          await report(f.orderNo, { toStatus: 'PRINTING', occurredAt }).expect(
            400,
          ),
        ),
      ).toBe('VALIDATION_FAILED');
    // 5분 안의 미래는 받는다
    await report(f.orderNo, {
      toStatus: 'PRINTING',
      occurredAt: at(4 * 60),
    }).expect(201);
  });
});
