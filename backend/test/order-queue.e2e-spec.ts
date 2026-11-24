import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { IdempotencyService } from '../src/common/idempotency.service';
import * as s from '../src/db/schema';
import type { createLocalTestDatabase } from './support/local-test-database';
import { createOrderStatusKit } from './support/order-status-kit';

const kit = createOrderStatusKit({
  status: 'REVIEWING',
  payment: 'PAID',
  toStatus: 'QUEUED',
  recordStatusEvent: true,
});
const { fixture, url, send, current, events, keyRow, expectError } = kit;
let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
let closedApp: INestApplication<App>;
let idempotency: IdempotencyService;

describe('Jira 31 제작 대기 — 실제 공통 모듈·PostgreSQL·HTTP', () => {
  beforeAll(async () => {
    ({ context, closedApp, idempotency } = await kit.start());
  }, 30000);

  afterAll(() => kit.stop());

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 결제된 검토 주문을 제작 대기로 전환한다',
    async (role) => {
      const f = await fixture({ role });
      const before = Date.now();
      const key = randomUUID();
      const response = await send(
        f,
        { toStatus: 'QUEUED', reason: '입금·파일 확인 완료' },
        key,
      );
      expect(response.status).toBe(201);
      expect(response.body as unknown).toMatchObject({
        seq: 3,
        fromStatus: 'REVIEWING',
        toStatus: 'QUEUED',
        applied: true,
      });
      const state = await current(f);
      expect(state.status).toBe('QUEUED');
      expect(state.paymentStatus).toBe('PAID');
      expect(state.productionStartedAt).toEqual(state.statusOccurredAt);
      expect(state.productionStartedAt?.getTime()).toBeGreaterThanOrEqual(
        before,
      );
      expect(state.productionStartedAt?.getTime()).toBeLessThanOrEqual(
        Date.now(),
      );
      expect(state.printingStartedAt).toBeNull();
      expect(state.totalKrw).toBe(f.order.totalKrw);
      const event = (await events(f))[2];
      expect(event).toMatchObject({
        seq: 3,
        applied: true,
        source: 'WEB',
        actorType: 'OPERATOR',
        actorUserId: f.operator.userId,
      });
      expect(event?.occurredAt).toEqual(state.productionStartedAt);
      expect(await keyRow(f, key)).toMatchObject({
        status: 'COMPLETED',
        responseStatus: 201,
        responseBody: response.body as unknown,
      });
      expect(
        await context.db
          .select()
          .from(s.payments)
          .where(eq(s.payments.orderId, f.order.id)),
      ).toHaveLength(0);
      expect(
        await context.db
          .select()
          .from(s.notifications)
          .where(eq(s.notifications.orderId, f.order.id)),
      ).toHaveLength(0);
    },
  );

  it('운영자의 멱등성 키 없는 제작 투입도 허용한다', async () => {
    const f = await fixture();
    await send(f).expect(201);
    expect((await current(f)).productionStartedAt).not.toBeNull();
  });

  it.each(s.paymentStatus.enumValues.filter((payment) => payment !== 'PAID'))(
    '%s는 이력과 제작 시각을 남기지 않는다',
    async (payment) => {
      const f = await fixture({ payment });
      const key = randomUUID();
      const before = await current(f);
      expectError(
        await send(f, { toStatus: 'QUEUED' }, key),
        409,
        'PAYMENT_REQUIRED',
      );
      expect(await current(f)).toEqual(before);
      expect(await events(f)).toHaveLength(2);
      expect(await keyRow(f, key)).toBeUndefined();
    },
  );

  it('입력 본문의 결제 상태를 신뢰하지 않는다', async () => {
    const f = await fixture({ payment: 'UNPAID' });
    expectError(
      await send(f, { toStatus: 'QUEUED', paymentStatus: 'PAID' }),
      409,
      'PAYMENT_REQUIRED',
    );
    expect((await current(f)).paymentStatus).toBe('UNPAID');
  });

  it.each([null, false, 0, ''])(
    '명시한 잘못된 본문 %j를 기본 제작 대기 요청으로 바꾸지 않는다',
    async (body) => {
      const f = await fixture();
      const before = await current(f);
      expectError(await send(f, body), 400, 'VALIDATION_FAILED');
      expect(await current(f)).toEqual(before);
      expect(await events(f)).toHaveLength(2);
    },
  );

  it.each(['RECEIVED', 'SHIPPED', 'CANCELLED', 'REJECTED'] as const)(
    '%s에서 검토를 생략하거나 끝난 주문을 투입하지 않는다',
    async (status) => {
      const f = await fixture({ status });
      const before = await current(f);
      const history = await events(f);
      const key = randomUUID();
      expectError(
        await send(f, { toStatus: 'QUEUED' }, key),
        409,
        'INVALID_STATUS_TRANSITION',
      );
      expect(await current(f)).toEqual(before);
      expect(await events(f)).toEqual(history);
      expect(await keyRow(f, key)).toBeUndefined();
    },
  );

  it('검토 생략은 결제 오류보다 상태 오류로 거부하며 중간 상태를 생성하지 않는다', async () => {
    const f = await fixture({ status: 'RECEIVED', payment: 'UNPAID' });
    expectError(await send(f), 409, 'INVALID_STATUS_TRANSITION');
    expect(await events(f)).toHaveLength(1);
  });

  it.each(s.paymentStatus.enumValues)(
    '이미 제작 대기인 %s 주문은 시각을 보존하고 DUPLICATE만 기록한다',
    async (payment) => {
      const f = await fixture({ status: 'QUEUED', payment });
      await context.db
        .update(s.orders)
        .set({
          productionStartedAt: new Date('2026-10-01T01:00:00Z'),
          printingStartedAt: new Date('2026-10-01T02:00:00Z'),
        })
        .where(eq(s.orders.id, f.order.id));
      const before = await current(f);
      const response = await send(f, { toStatus: 'QUEUED' }, randomUUID());
      expect(response.status).toBe(200);
      expect(response.body as unknown).toMatchObject({
        seq: 3,
        applied: false,
        notAppliedReason: 'DUPLICATE',
      });
      expect(await current(f)).toEqual(before);
      expect((await events(f))[2]).toMatchObject({
        applied: false,
        notAppliedReason: 'DUPLICATE',
      });
    },
  );

  it('기존 최초 제작 시각이 있으면 새 적용에서도 덮어쓰지 않는다', async () => {
    const f = await fixture();
    const firstProduction = new Date('2026-09-30T01:00:00Z');
    await context.db
      .update(s.orders)
      .set({ productionStartedAt: firstProduction })
      .where(eq(s.orders.id, f.order.id));
    await send(f).expect(201);
    const after = await current(f);
    expect(after.productionStartedAt).toEqual(firstProduction);
    expect(after.statusOccurredAt).not.toEqual(firstProduction);
  });

  it('중복 요청으로 누락된 제작 시각을 임의로 보정하지 않는다', async () => {
    const f = await fixture({ status: 'QUEUED' });
    const before = await current(f);
    await send(f).expect(200);
    expect(await current(f)).toEqual(before);
  });

  it('같은 키는 최초 201을 재생하며 최초 시각과 이력이 늘지 않는다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, { toStatus: 'QUEUED' }, key);
    const state = await current(f);
    const replay = await send(f, { toStatus: 'QUEUED' }, key);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect(await current(f)).toEqual(state);
    expect(await events(f)).toHaveLength(3);
  });

  it('나중에 출력 상태가 된 뒤에도 동일 키는 당시 응답만 재생한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, { toStatus: 'QUEUED' }, key);
    await context.db
      .update(s.orders)
      .set({ status: 'PRINTING', printingStartedAt: new Date() })
      .where(eq(s.orders.id, f.order.id));
    const state = await current(f);
    const replay = await send(f, { toStatus: 'QUEUED' }, key);
    expect(replay.status).toBe(201);
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect(await current(f)).toEqual(state);
    expect(await events(f)).toHaveLength(3);
  });

  it('같은 키의 내용 변경은 거부하고 새 키 중복의 200도 재생한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const duplicateKey = randomUUID();
    await send(f, { toStatus: 'QUEUED' }, key).expect(201);
    expectError(
      await send(f, { toStatus: 'QUEUED', reason: '변경' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    const duplicate = await send(f, { toStatus: 'QUEUED' }, duplicateKey);
    expect(duplicate.status).toBe(200);
    const replay = await send(f, { toStatus: 'QUEUED' }, duplicateKey);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(duplicate.body as unknown);
    expect(await events(f)).toHaveLength(4);
  });

  it('결제 대기에서 실패한 키는 결제 확인 후 재시도할 수 있다', async () => {
    const f = await fixture({ payment: 'UNPAID' });
    const key = randomUUID();
    expectError(
      await send(f, { toStatus: 'QUEUED' }, key),
      409,
      'PAYMENT_REQUIRED',
    );
    await context.db
      .update(s.orders)
      .set({ paymentStatus: 'PAID' })
      .where(eq(s.orders.id, f.order.id));
    await send(f, { toStatus: 'QUEUED' }, key).expect(201);
    expect(await events(f)).toHaveLength(3);
  });

  it('인증 이후 결제가 환불 상태로 바뀌면 잠금 후 다시 확인한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const execute = idempotency.execute.bind(idempotency);
    const spy = jest
      .spyOn(idempotency, 'execute')
      .mockImplementationOnce(async (req, work) => {
        await context.db
          .update(s.orders)
          .set({ paymentStatus: 'REFUND_REQUESTED' })
          .where(eq(s.orders.id, f.order.id));
        return execute(req, work);
      });
    try {
      expectError(
        await send(f, { toStatus: 'QUEUED' }, key),
        409,
        'PAYMENT_REQUIRED',
      );
      expect((await current(f)).productionStartedAt).toBeNull();
      expect(await events(f)).toHaveLength(2);
      expect(await keyRow(f, key)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('사람 사용자의 출처와 발생 시각은 서버 값으로 기록한다', async () => {
    const f = await fixture();
    const before = Date.now();
    await send(f, {
      toStatus: 'QUEUED',
      source: 'MES',
      occurredAt: '2099-01-01T00:00:00Z',
    }).expect(201);
    const event = (await events(f))[2];
    expect(event?.source).toBe('WEB');
    expect(event?.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(event?.occurredAt).toEqual((await current(f)).productionStartedAt);
  });

  it('고객의 제작 투입은 키나 본문 검증 전에 차단한다', async () => {
    const f = await fixture();
    expectError(
      await send(f, {}, 'x'.repeat(129), f.customer.token),
      403,
      'FORBIDDEN',
    );
    expect(await events(f)).toHaveLength(2);
  });

  it('실제 인증 연결 전 기본 API는 임의 토큰으로 사용할 수 없다', async () => {
    const f = await fixture();
    const response = await request(closedApp.getHttpServer())
      .post(url(f))
      .set('Authorization', 'Bearer fake')
      .set('X-User-Id', f.operator.userId)
      .send({ toStatus: 'QUEUED' });
    expectError(response, 401, 'UNAUTHORIZED');
    expect((await current(f)).productionStartedAt).toBeNull();
  });

  it.each(['DISABLED', 'ROLE_CHANGED', 'TOKEN_CHANGED'] as const)(
    '%s 사용자는 성공 응답도 재생할 수 없다',
    (change) => kit.expectNoReplayAfterAccountChange(change, 3),
  );

  it('형식 오류는 보관·재생하고 같은 키로 본문을 고치면 거부한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const body = { toStatus: 'QUEUED', reason: 1 };
    const first = await send(f, body, key);
    expectError(first, 400, 'VALIDATION_FAILED');
    expect(first.body as unknown).toMatchObject({
      error: { details: { fields: [{ path: 'reason' }] } },
    });
    const replay = await send(f, body, key);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expectError(
      await send(f, { toStatus: 'QUEUED' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expect(await events(f)).toHaveLength(2);
  });

  it('새 키 동시 요청은 전환 1회·중복 4회로 최초 시각과 순번을 보장한다', async () => {
    const f = await fixture();
    await kit.sendConcurrently(f);
    const history = await events(f);
    expect(history.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const applied = history.filter(
      (event) => event.toStatus === 'QUEUED' && event.applied,
    );
    expect(applied).toHaveLength(1);
    expect((await current(f)).productionStartedAt).toEqual(
      applied[0]?.occurredAt,
    );
  });

  it('같은 키 동시 요청은 실제 적용과 성공 응답을 한 번만 남긴다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => send(f, { toStatus: 'QUEUED' }, key)),
    );
    expect(
      responses.every((response) => [201, 409].includes(response.status)),
    ).toBe(true);
    expect(responses.some((response) => response.status === 201)).toBe(true);
    expect(await events(f)).toHaveLength(3);
    expect(await keyRow(f, key)).toMatchObject({ status: 'COMPLETED' });
  });

  it('검토와 제작 투입이 경합해도 검토 이력보다 먼저 제작되지 않는다', async () => {
    const f = await fixture({ status: 'RECEIVED' });
    const queueKey = randomUUID();
    const [review, queue] = await Promise.all([
      send(f, { toStatus: 'REVIEWING' }, randomUUID()),
      send(f, { toStatus: 'QUEUED' }, queueKey),
    ]);
    expect(review.status).toBe(201);
    expect([201, 409]).toContain(queue.status);
    if (queue.status === 409) {
      expectError(queue, 409, 'INVALID_STATUS_TRANSITION');
      await send(f, { toStatus: 'QUEUED' }, queueKey).expect(201);
    }
    expect((await events(f)).map((event) => event.toStatus)).toEqual([
      'RECEIVED',
      'REVIEWING',
      'QUEUED',
    ]);
  });

  it.each(['orders', 'order_status_events', 'idempotency_keys'] as const)(
    '%s 저장 실패는 최초 제작 시각까지 함께 롤백한다',
    async (table) => {
      const f = await fixture();
      const key = randomUUID();
      const before = await current(f);
      const history = await events(f);
      const columns = {
        orders: 'id',
        order_status_events: 'order_id',
        idempotency_keys: 'key',
      } as const;
      const column = columns[table];
      const value = table === 'idempotency_keys' ? key : f.order.id;
      await context.pool.query(
        `CREATE FUNCTION queue_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.${column}::text = TG_ARGV[0] AND ${table === 'idempotency_keys' ? "NEW.status = 'COMPLETED'" : 'true'} THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$`,
      );
      await context.pool.query(
        `CREATE TRIGGER queue_test_fail BEFORE ${table === 'order_status_events' ? 'INSERT' : 'UPDATE'} ON ${table} FOR EACH ROW EXECUTE FUNCTION queue_test_fail('${value}')`,
      );
      try {
        expectError(
          await send(f, { toStatus: 'QUEUED' }, key),
          500,
          'INTERNAL_ERROR',
        );
        expect(await current(f)).toEqual(before);
        expect(await events(f)).toEqual(history);
        expect(await keyRow(f, key)).toBeUndefined();
      } finally {
        await context.pool.query(`DROP TRIGGER queue_test_fail ON ${table}`);
        await context.pool.query('DROP FUNCTION queue_test_fail()');
      }
      await send(f, { toStatus: 'QUEUED' }, key).expect(201);
      expect((await current(f)).productionStartedAt).not.toBeNull();
    },
  );

  it('응답 확정의 소유 토큰을 잃으면 주문·이력·최초 시각을 전부 롤백한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const before = await current(f);
    const history = await events(f);
    // DB 트리거로 업무 저장 직후의 소유 토큰 불일치를 주입한다. 키 엔진 자체는 실제 구현이다.
    await context.pool.query(
      `CREATE FUNCTION queue_test_owner() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = TG_ARGV[0]::uuid THEN UPDATE idempotency_keys SET owner_token = gen_random_uuid() WHERE scope_id = TG_ARGV[1]::uuid AND key = TG_ARGV[2]; END IF; RETURN NEW; END $$`,
    );
    await context.pool.query(
      `CREATE TRIGGER queue_test_owner BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION queue_test_owner('${f.order.id}', '${f.operator.userId}', '${key}')`,
    );
    try {
      expectError(
        await send(f, { toStatus: 'QUEUED' }, key),
        409,
        'IDEMPOTENCY_KEY_IN_PROGRESS',
      );
      expect(await current(f)).toEqual(before);
      expect(await events(f)).toEqual(history);
      expect(await keyRow(f, key)).toBeUndefined();
    } finally {
      await context.pool.query('DROP TRIGGER queue_test_owner ON orders');
      await context.pool.query('DROP FUNCTION queue_test_owner()');
    }
    await send(f, { toStatus: 'QUEUED' }, key).expect(201);
  });

  it.each(['PRINTING', 'COMPLETED'] as const)(
    '%s에서의 재제작은 최초 제작 투입으로 처리하지 않는다',
    async (status) => {
      const f = await fixture({ status });
      const before = await current(f);
      // 재제작 되돌림(Jira 128)은 최초 제작 시각을 다시 쓰지 않는다.
      await send(f, {
        toStatus: 'QUEUED',
        reason: '재제작',
        fault: 'COMPANY',
      }).expect(201);
      expect(await current(f)).toMatchObject({
        status: 'QUEUED',
        productionStartedAt: before.productionStartedAt,
        remakeCount: before.remakeCount + 1,
      });
      expect((await events(f)).at(-1)).toMatchObject({
        isRollback: true,
        fault: 'COMPANY',
      });
    },
  );
});
