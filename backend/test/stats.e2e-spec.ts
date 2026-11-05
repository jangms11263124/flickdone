import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { kstToday } from '../src/stats/stats-range';
import {
  statsSummaryResponseSchema,
  statsTimeseriesResponseSchema,
} from '../src/stats/stats.schema';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  registerAndLogin,
  type AuthenticatedOrder,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * 주문 현황 통계 API (Jira 192, docs/api.md 9장).
 * 주문·입금·환불·재제작은 실제 API로 만들고, 매출 시험은 지난 날짜(2025년)로 입금·환불일을 넣어 기간을 나눈다
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const code = (res: request.Response) => (res.body as ErrorBody).error.code;

type Order = AuthenticatedOrder & { totalKrw: number; vatKrw: number };

describeIfDb('주문 현황 통계 API (e2e)', () => {
  let harness: OrderAuthHarness;
  let operator: OrderLogin;
  let admin: OrderLogin;
  let customer: OrderLogin;
  const http = () => request(harness.app.getHttpServer());

  const get = (path: string, query: object, login = operator) =>
    http()
      .get(`/api/v1/admin/stats/${path}`)
      .query(query)
      .set('Authorization', login.authorization);
  const summary = async (query: object) =>
    statsSummaryResponseSchema.parse(
      (await get('summary', query).expect(200)).body,
    );
  const series = async (query: object) =>
    statsTimeseriesResponseSchema.parse(
      (await get('timeseries', query).expect(200)).body,
    );
  const month = (m: string) => ({
    from: `${m}-01`,
    to: `${m}-${new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate()}`,
  });

  async function order(): Promise<Order> {
    // 주문마다 고객·직원을 새로 가입시켜 IP별 가입 한도를 비운다
    await harness.db.delete(s.rateLimitCounters);
    const f = await authenticatedOrder(harness, 'REVIEWING');
    const [row] = await harness.db
      .select()
      .from(s.orders)
      .where(eq(s.orders.id, f.orderId));
    if (!row) throw new Error('주문이 없습니다');
    return { ...f, totalKrw: row.totalKrw, vatKrw: row.vatKrw };
  }
  /** 준비 단계의 실패 원인이 보이게 응답 본문을 함께 던진다 */
  async function created(pending: request.Test) {
    const res = await pending;
    if (res.status !== 201)
      throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    return res;
  }
  const move = (f: Order, body: object) =>
    created(
      http()
        .post(`/api/v1/orders/${f.orderNo}/status-events`)
        .set('Authorization', f.staff.authorization)
        .set('Idempotency-Key', randomUUID())
        .send(body),
    );
  const pay = (f: Order, paidAt: string, remake?: number) =>
    created(
      http()
        .post(`/api/v1/orders/${f.orderNo}/payments/confirm`)
        .set('Authorization', f.staff.authorization)
        .send({
          amountKrw: remake ?? f.totalKrw + f.vatKrw,
          method: 'BANK_TRANSFER',
          paidAt,
          ...(remake === undefined ? {} : { purpose: 'REMAKE' }),
        }),
    );
  const refund = (f: Order, refundedAt: string) =>
    created(
      http()
        .post(`/api/v1/orders/${f.orderNo}/payments/refund-complete`)
        .set('Authorization', f.staff.authorization)
        .send({
          amountKrw: f.totalKrw + f.vatKrw,
          method: 'BANK_TRANSFER',
          refundedAt,
        }),
    );
  const customerRollback = (f: Order, remakeChargeKrw: number) =>
    move(f, {
      toStatus: 'QUEUED',
      reason: '고객 파일 오류',
      fault: 'CUSTOMER',
      remakeChargeKrw,
    });

  // 매출 시험 데이터 (2025년). 이름은 각 시험의 기대값을 만들 때 쓴다
  let paid: Order; // 3월 10일 입금
  let refunded: Order; // 3월 11일 입금 → 취소 → 4월 2일 환불
  let refundPending: Order; // 3월 12일 입금 → 취소 (환불 대기)
  let remade: Order; // 5월 5일 입금, 재제작 청구 1000·0·2000·5000(미납)
  let kstMidnight: Order; // UTC 8월 31일 15:00 = KST 9월 1일 0시
  let beforeMidnight: Order; // UTC 8월 31일 14:59:59 = KST 8월 31일

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
    await harness.db
      .insert(s.policySettings)
      .values({ key: 'CALENDAR', value: { holidays: [] } })
      .onConflictDoNothing();
    operator = await registerAndLogin(harness, 'OPERATOR');
    admin = await registerAndLogin(harness, 'ADMIN');
    customer = await registerAndLogin(harness);

    paid = await order();
    await pay(paid, '2025-03-10T03:00:00Z');

    refunded = await order();
    await pay(refunded, '2025-03-11T03:00:00Z');
    await move(refunded, { toStatus: 'CANCELLED' });
    await refund(refunded, '2025-04-02T03:00:00Z');

    refundPending = await order();
    await pay(refundPending, '2025-03-12T03:00:00Z');
    await move(refundPending, { toStatus: 'CANCELLED' });

    remade = await order();
    await pay(remade, '2025-05-05T03:00:00Z');
    await move(remade, { toStatus: 'REVIEWING' });
    await move(remade, { toStatus: 'QUEUED' });
    await move(remade, { toStatus: 'PRINTING' });
    await customerRollback(remade, 1000);
    // 입금일은 운영자가 과거로 적을 수 있다 → 짝은 입금일이 아니라 기록 순서로 정한다
    await pay(remade, '2025-07-20T03:00:00Z', 1100);
    await move(remade, { toStatus: 'PRINTING' });
    await customerRollback(remade, 0); // 0원 청구는 입금이 없다
    await move(remade, { toStatus: 'PRINTING' });
    await move(remade, {
      toStatus: 'QUEUED',
      reason: '레진 오염',
      fault: 'COMPANY',
    });
    await move(remade, { toStatus: 'PRINTING' });
    await customerRollback(remade, 2000);
    await pay(remade, '2025-06-05T03:00:00Z', 2200);
    await move(remade, { toStatus: 'PRINTING' });
    await customerRollback(remade, 5000); // 미납으로 남는다

    kstMidnight = await order();
    await pay(kstMidnight, '2025-08-31T15:00:00Z');
    beforeMidnight = await order();
    await pay(beforeMidnight, '2025-08-31T14:59:59Z');
  }, 120000);

  afterAll(async () => {
    await harness?.close();
  });

  it('권한: 로그인 안 하면 401, 고객은 403, 운영자·관리자는 200', async () => {
    for (const path of ['summary', 'timeseries']) {
      const query = { metric: 'ORDERS' };
      await http().get(`/api/v1/admin/stats/${path}`).query(query).expect(401);
      expect(code(await get(path, query, customer).expect(403))).toBe(
        'FORBIDDEN',
      );
      await get(path, query, operator).expect(200);
      await get(path, query, admin).expect(200);
    }
  });

  it.each([
    ['summary', { from: '2026-11-04', to: '2026-11-03' }, 'from'],
    ['summary', { from: '2026-13-01' }, 'from'],
    ['summary', { to: '2026-02-30' }, 'to'],
    ['summary', { from: '1999-12-31' }, 'from'],
    ['timeseries', { metric: 'SALES' }, 'metric'],
    ['timeseries', {}, 'metric'],
    ['timeseries', { metric: 'ORDERS', granularity: 'YEAR' }, 'granularity'],
    [
      'timeseries',
      { metric: 'ORDERS', from: '2025-01-01', to: '2026-01-02' },
      'from',
    ],
  ])('%s %j는 400 (%s)', async (path, query, field) => {
    const res = await get(path, query).expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
    expect((res.body as ErrorBody).error.details).toEqual({
      fields: [expect.objectContaining({ path: field })],
    });
  });

  it('상태별 건수는 기간과 상관없이 지금 상태, 접수 건수는 기간 안만', async () => {
    const before = await summary({});
    const received = await order();
    const cancelled = await order();
    await move(cancelled, { toStatus: 'CANCELLED' });
    const after = await summary({});
    expect(new Set(Object.keys(after.statusCounts))).toEqual(
      new Set(s.orderStatus.enumValues),
    );
    expect(after.statusCounts.RECEIVED - before.statusCounts.RECEIVED).toBe(1);
    expect(after.statusCounts.CANCELLED - before.statusCounts.CANCELLED).toBe(
      1,
    );
    expect(after.orderCount - before.orderCount).toBe(2);
    expect(received.orderNo).not.toBe(cancelled.orderNo);
    // 2020년에 접수된 주문은 없다. 상태별 건수는 기간과 상관없이 같다
    const old = await summary(month('2020-01'));
    expect(old.orderCount).toBe(0);
    expect(old.statusCounts).toEqual(after.statusCounts);
  });

  it('요약 기본 기간은 이번 달 1일부터 오늘까지 (KST)', async () => {
    const today = kstToday();
    const res = await summary({});
    expect(res).toMatchObject({ from: `${today.slice(0, 8)}01`, to: today });
  });

  it('매출 = 결제 확인 주문의 공급가 + 재제작 청구 − 환불 완료 (결제일·환불일 기준)', async () => {
    const march = await summary(month('2025-03'));
    // 입금액(부가세 포함)이 아니라 공급가를 더한다. 환불 대기는 아직 빼지 않는다
    const marchKrw = paid.totalKrw + refunded.totalKrw + refundPending.totalKrw;
    expect(march.revenue).toEqual({
      orderKrw: marchKrw,
      remakeKrw: 0,
      refundKrw: 0,
      netKrw: marchKrw,
    });
    expect(marchKrw).not.toBe(
      paid.totalKrw +
        paid.vatKrw +
        refunded.totalKrw +
        refunded.vatKrw +
        refundPending.totalKrw +
        refundPending.vatKrw,
    );
    // 지난달 입금, 이번 달 환불 → 이번 달 순매출은 음수
    expect((await summary(month('2025-04'))).revenue).toEqual({
      orderKrw: 0,
      remakeKrw: 0,
      refundKrw: refunded.totalKrw,
      netKrw: -refunded.totalKrw,
    });
    // 같은 기간에 입금과 환불이 있으면 상쇄된다
    expect(
      (await summary({ from: '2025-03-01', to: '2025-04-30' })).revenue,
    ).toMatchObject({
      netKrw: paid.totalKrw + refundPending.totalKrw,
    });
  });

  it('재제작 입금은 그 입금이 갚은 청구액(부가세 제외)을 입금일에 더한다. 0원·회사 귀책·미납은 0', async () => {
    expect((await summary(month('2025-05'))).revenue).toMatchObject({
      orderKrw: remade.totalKrw,
      remakeKrw: 0,
    });
    // 두 번째 청구(2000)를 6월 5일로, 첫 청구(1000)를 7월 20일로 입금 기록했다
    expect((await summary(month('2025-06'))).revenue).toEqual({
      orderKrw: 0,
      remakeKrw: 2000,
      refundKrw: 0,
      netKrw: 2000,
    });
    expect((await summary(month('2025-07'))).revenue.remakeKrw).toBe(1000);
    // 입금된 1000 + 2000만. 미납 5000은 어디에도 없다
    expect(
      (await summary({ from: '2025-01-01', to: '2025-12-31' })).revenue
        .remakeKrw,
    ).toBe(3000);
  });

  it('KST 날짜로 나눈다: UTC 8월 31일 15:00은 9월 1일, 14:59:59는 8월 31일', async () => {
    expect(
      (await summary({ from: '2025-09-01', to: '2025-09-01' })).revenue
        .orderKrw,
    ).toBe(kstMidnight.totalKrw);
    expect(
      (await summary({ from: '2025-08-31', to: '2025-08-31' })).revenue
        .orderKrw,
    ).toBe(beforeMidnight.totalKrw);
  });

  it('일 단위 추이: 빈 날도 0, 오래된 순, 합계는 요약 순매출과 같다', async () => {
    const range = { from: '2025-03-09', to: '2025-03-13' };
    const res = await series({ metric: 'REVENUE', ...range });
    expect(res).toMatchObject({ metric: 'REVENUE', granularity: 'DAY' });
    expect(res.points).toEqual([
      { start: '2025-03-09', value: 0 },
      { start: '2025-03-10', value: paid.totalKrw },
      { start: '2025-03-11', value: refunded.totalKrw },
      { start: '2025-03-12', value: refundPending.totalKrw },
      { start: '2025-03-13', value: 0 },
    ]);
    const total = res.points.reduce((sum, p) => sum + p.value, 0);
    expect(total).toBe((await summary(range)).revenue.netKrw);
  });

  it('월 단위 추이는 월별 요약과 같고, 주 단위는 월요일부터 범위 안만 센다', async () => {
    const res = await series({
      metric: 'REVENUE',
      granularity: 'MONTH',
      from: '2025-03-15',
      to: '2025-07-31',
    });
    expect(res.points.map((p) => p.start)).toEqual([
      '2025-03-01',
      '2025-04-01',
      '2025-05-01',
      '2025-06-01',
      '2025-07-01',
    ]);
    expect(res.points.map((p) => p.value)).toEqual([
      0, // 3월 15일부터라 3월 입금은 빠진다
      -refunded.totalKrw,
      remade.totalKrw,
      2000,
      1000,
    ]);
    // 2025-03-12(수)부터: 첫 주는 3월 10일(월) 시작이지만 12일 입금만 센다
    const weeks = await series({
      metric: 'REVENUE',
      granularity: 'WEEK',
      from: '2025-03-12',
      to: '2025-03-23',
    });
    expect(weeks.points).toEqual([
      { start: '2025-03-10', value: refundPending.totalKrw },
      { start: '2025-03-17', value: 0 },
    ]);
  });

  it('주문 수 추이 기본은 오늘까지 30일, 오늘 접수 건수가 요약과 같다', async () => {
    const today = kstToday();
    const res = await series({ metric: 'ORDERS' });
    expect(res.points).toHaveLength(30);
    expect(res.to).toBe(today);
    expect(res.points.at(-1)?.start).toBe(today);
    expect(res.points.at(-1)?.value).toBe(
      (await summary({ from: today, to: today })).orderCount,
    );
    const weeks = await series({ metric: 'ORDERS', granularity: 'WEEK' });
    const months = await series({ metric: 'ORDERS', granularity: 'MONTH' });
    expect([weeks.points.length, months.points.length]).toEqual([12, 12]);
  });
});
