import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { ObjectStorage } from '../src/storage/object-storage';
import { mesStub } from '../tools/mes-stub';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  createServiceClient,
  transition,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/** -130 MES 스텁(tools/mes-stub.ts)을 실제로 띄운 앱에 돌린다 (시나리오 9 시연 절차, docs/api.md) */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('MES 스텁 (e2e)', () => {
  let context: OrderAuthHarness;
  let env: { MES_API_BASE_URL: string; MES_TOKEN: string };
  const storage = new FakeObjectStorage();
  const run = async (args: string[], overrides = {}) => {
    const lines: string[] = [];
    const code = await mesStub(args, { ...env, ...overrides }, (line) =>
      lines.push(line),
    );
    return { code, output: lines.join('\n') };
  };

  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
    await context.app.listen(0, '127.0.0.1');
    const { port } = (
      context.app.getHttpServer() as unknown as Server
    ).address() as AddressInfo;
    const { authorization } = await createServiceClient(context, [
      'PRODUCTION_READ',
      'PRODUCTION_EVENT_WRITE',
      'SHIPMENT_WRITE',
    ]);
    env = {
      MES_API_BASE_URL: `http://127.0.0.1:${port}/api/v1`,
      MES_TOKEN: authorization.slice('Bearer '.length),
    };
  }, 30_000);
  afterAll(async () => {
    await context?.close();
  });

  it('queued → run으로 제작 대기 주문을 출고까지 보고하고, 토큰·서명 URL은 출력하지 않는다', async () => {
    await context.db.delete(s.rateLimitCounters);
    const f = await authenticatedOrder(context, 'QUEUED');
    await transition(context, f, f.staff.authorization, randomUUID()).expect(
      201,
    );
    const queued = await run(['queued']);
    expect(queued.code).toBe(0);
    expect(queued.output).toContain(`${f.orderNo} 품목 2개 재제작 0회`);
    const shipped = await run(['run', f.orderNo]);
    expect(shipped.code).toBe(0);
    expect(shipped.output).toContain(
      `${f.orderNo} PRINTING: 201 QUEUED → PRINTING 적용`,
    );
    expect(shipped.output).toContain(
      `${f.orderNo} SHIPPED: 201 COMPLETED → SHIPPED 적용`,
    );
    expect(shipped.output).toMatch(/출력 파일 받음 \(mm/);
    const [order] = await context.db
      .select({ status: s.orders.status })
      .from(s.orders)
      .where(eq(s.orders.id, f.orderId));
    expect(order!.status).toBe('SHIPPED');
    for (const output of [queued.output, shipped.output]) {
      expect(output.includes(env.MES_TOKEN)).toBe(false);
      expect(output.includes('http')).toBe(false);
    }
    // 끝난 주문에 늦은 시각의 보고 → 409를 보여 주고 1
    const rejected = await run([
      'report',
      f.orderNo,
      'PRINTING',
      '--occurred-at',
      new Date(Date.now() - 60_000).toISOString(),
    ]);
    expect(rejected.code).toBe(1);
    expect(rejected.output).toContain(
      `${f.orderNo} PRINTING: 409 INVALID_STATUS_TRANSITION`,
    );
    // 같은 키로 다시 보내면 처음 응답을 그대로 보여 준다
    // 같은 키로 다시 보낼 때는 출력된 키·시각을 그대로 넣으면 처음 응답을 받는다
    const occurredAt = new Date().toISOString();
    const resend = [
      'report',
      f.orderNo,
      'SHIPPED',
      '--key',
      randomUUID(),
      '--occurred-at',
      occurredAt,
    ];
    const first = await run(resend);
    const again = await run(resend);
    expect(first.output).toContain('200 SHIPPED → SHIPPED 기록만 DUPLICATE');
    expect(first.output).toContain(`--occurred-at ${occurredAt}`);
    // DUPLICATE는 MES 규칙상 받아들인 보고라 0
    expect([first.code, again.code]).toEqual([0, 0]);
    expect(again.output).toContain('(재전송 응답)');
  }, 60_000);

  it('report: 늦은 보고(200 LATE)는 적용되지 않았으므로 1', async () => {
    await context.db.delete(s.rateLimitCounters);
    const f = await authenticatedOrder(context, 'QUEUED');
    await transition(context, f, f.staff.authorization, randomUUID()).expect(
      201,
    );
    const late = await run([
      'report',
      f.orderNo,
      'PRINTING',
      '--occurred-at',
      new Date(Date.now() - 60 * 60_000).toISOString(),
    ]);
    expect(late.code).toBe(1);
    expect(late.output).toContain(
      `${f.orderNo} PRINTING: 200 QUEUED → PRINTING 기록만 LATE`,
    );
    const [order] = await context.db
      .select({ status: s.orders.status })
      .from(s.orders)
      .where(eq(s.orders.id, f.orderId));
    expect(order!.status).toBe('QUEUED');
  }, 60_000);

  it('설정이 없거나 사용법이 틀리면 2', async () => {
    expect((await run(['queued'], { MES_TOKEN: '' })).code).toBe(2);
    expect(
      (await run(['queued'], { MES_API_BASE_URL: 'localhost:3000/api/v1' }))
        .code,
    ).toBe(2);
    for (const args of [
      [],
      ['unknown'],
      ['report', 'ORD-1', 'CANCELLED'],
      ['report', 'ORD-1', 'PRINTING', '--when', 'x'],
      ['run'],
    ])
      expect((await run(args)).code).toBe(2);
  });
});
