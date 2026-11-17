import { randomUUID } from 'node:crypto';
import { Global, HttpStatus, Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ApiError } from '../src/common/api-error';
import { CommonModule } from '../src/common/common.module';
import { IdempotencyService } from '../src/common/idempotency.service';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { OrderAuthentication } from '../src/orders/order-authentication';
import type { OrderActor } from '../src/orders/order-authentication';
import {
  expectedDueDate,
  type OrderCreated,
} from '../src/orders/order-creation.service';
import { OrdersModule } from '../src/orders/orders.module';
import { createLocalTestDatabase } from './support/local-test-database';
import { createOrderFixture } from './support/order-creation.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { accountChangePatch } from './support/order-account-change';

type Fixture = Awaited<ReturnType<typeof createOrderFixture>>;
let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
let app: INestApplication<App>;
let idempotency: IdempotencyService;
const actors = new Map<string, OrderActor>();

@Global()
@Module({
  providers: [{ provide: DRIZZLE, useFactory: () => context.db }],
  exports: [DRIZZLE],
})
class TestDatabaseModule {}

async function fixture(options: Parameters<typeof createOrderFixture>[1] = {}) {
  const f = await createOrderFixture(context.db, options);
  actors.set(f.actor.userId, f.actor);
  return f;
}

function file(f: Fixture, index = 0) {
  const row = f.files[index];
  if (!row) throw new Error('fixture file missing');
  return row;
}

function item(f: Fixture, index = 0) {
  const row = f.revisionItems[index];
  if (!row) throw new Error('fixture item missing');
  return row;
}

function send(
  f: Fixture,
  body: unknown = f.command,
  key: string | undefined = randomUUID(),
  subject = f.actor.userId,
) {
  const pending = request(app.getHttpServer())
    .post('/api/v1/orders')
    .set('Authorization', `Bearer ${subject}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body) ?? '');
  return key === '' ? pending : pending.set('Idempotency-Key', key ?? '');
}

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.body as unknown).toMatchObject({ error: { code } });
}

async function state(f: Fixture) {
  const result = await context.pool.query<Record<string, unknown>>(
    `SELECT
    (SELECT status::text FROM quotes WHERE id = $1) AS quote_status,
    (SELECT count(*)::int FROM orders) AS orders,
    (SELECT count(*)::int FROM order_items) AS items,
    (SELECT count(*)::int FROM order_status_events) AS events,
    (SELECT count(*)::int FROM notifications) AS notifications,
    (SELECT coalesce(sum(last_value), 0)::text FROM daily_sequences) AS sequence`,
    [f.quote.id],
  );
  return result.rows[0];
}

async function keyRow(f: Fixture, key: string) {
  return (
    await context.db
      .select()
      .from(s.idempotencyKeys)
      .where(
        and(
          eq(s.idempotencyKeys.scopeType, 'USER'),
          eq(s.idempotencyKeys.scopeId, f.actor.userId),
          eq(s.idempotencyKeys.key, key),
        ),
      )
  )[0];
}

async function saved(f: Fixture) {
  const [order] = await context.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.quoteId, f.quote.id));
  if (!order) throw new Error('saved order missing');
  const items = await context.db
    .select()
    .from(s.orderItems)
    .where(eq(s.orderItems.orderId, order.id))
    .orderBy(s.orderItems.itemNo);
  const events = await context.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, order.id))
    .orderBy(s.orderStatusEvents.seq);
  return { order, items, events };
}

describe('Jira 29 견적 기반 주문 생성 — 실제 공통 모듈·PostgreSQL·HTTP', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
    const module = await Test.createTestingModule({
      imports: [TestDatabaseModule, CommonModule, OrdersModule],
    })
      .overrideProvider(OrderAuthentication)
      .useValue({
        authenticate: (req: Request) => {
          const actor = actors.get(
            (req.get('Authorization') ?? '').replace(/^Bearer /, ''),
          );
          return actor
            ? Promise.resolve(actor)
            : Promise.reject(
                new ApiError(
                  HttpStatus.UNAUTHORIZED,
                  'UNAUTHORIZED',
                  '테스트 인증 실패',
                ),
              );
        },
      })
      .compile();
    idempotency = module.get(IdempotencyService);
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useLogger(false);
    await app.init();
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await context?.dispose();
    actors.clear();
  });

  it('확정 리비전에서 주문·품목·초기 이력·알림·응답을 저장한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const response = await send(f, f.command, key);
    expect(response.status).toBe(201);
    const body = response.body as OrderCreated;
    expect(body).toMatchObject({
      status: 'RECEIVED',
      paymentStatus: 'UNPAID',
      itemsTotal: 27000,
      total: 27000,
      vat: 2700,
      chargeAmount: 29700,
      quote: { quoteNo: f.quote.quoteNo, revisionNo: 1 },
    });
    const result = await saved(f);
    expect(result.order.customerId).toBe(f.user.id);
    expect(result.order.vatRate).toBe(f.revision.vatRate);
    expect(result.order.productionStartedAt).toBeNull();
    expect(result.items.map((row) => row.quantity)).toEqual([10, 10]);
    expect(result.items.map((row) => row.itemNo)).toEqual([
      `${body.orderNo}-01`,
      `${body.orderNo}-03`,
    ]);
    expect(result.items.map((row) => row.lineTotalKrw)).toEqual([12000, 15000]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      seq: 1,
      fromStatus: null,
      toStatus: 'RECEIVED',
      applied: true,
      actorUserId: f.user.id,
      actorType: 'CUSTOMER',
      source: 'WEB',
    });
    expect(
      (
        await context.db
          .select()
          .from(s.quotes)
          .where(eq(s.quotes.id, f.quote.id))
      )[0]?.status,
    ).toBe('ACCEPTED');
    const notices = await context.db
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.orderId, result.order.id));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      template: 'ORDER_RECEIVED',
      status: 'PENDING',
      userId: f.user.id,
    });
    expect(await keyRow(f, key)).toMatchObject({
      status: 'COMPLETED',
      responseStatus: 201,
      responseBody: body,
    });
    expect(result.order.id).toMatch(
      /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
    );
  });

  describe('05-3 받는 분·배송지·동의 (S15P31D110-287, 지금은 선택)', () => {
    const shipping = {
      recipientName: ' 홍길동 ',
      phone: '010-1234-5678',
      postalCode: '06236',
      address1: '서울 강남구 테헤란로 212',
      address2: '12층',
      note: '문 앞에 두세요',
    };

    it('보내지 않으면 지금처럼 주문하고 진행 알림은 받는 것으로 둔다', async () => {
      const f = await fixture();
      expect((await send(f)).status).toBe(201);
      expect((await saved(f)).order).toMatchObject({
        recipientName: null,
        shippingPrivacyAgreedAt: null,
        statusNotifications: true,
      });
    });

    it('배송지와 동의를 함께 보내면 저장하고, 연락처는 숫자만 둔다', async () => {
      const f = await fixture();
      const response = await send(f, {
        ...f.command,
        shipping,
        consents: { shippingPrivacy: true, statusNotifications: false },
      });
      expect(response.status).toBe(201);
      const { order } = await saved(f);
      expect(order).toMatchObject({
        recipientName: '홍길동',
        recipientPhone: '01012345678',
        shippingPostalCode: '06236',
        shippingAddress1: '서울 강남구 테헤란로 212',
        shippingAddress2: '12층',
        shippingNote: '문 앞에 두세요',
        statusNotifications: false,
      });
      expect(order.shippingPrivacyAgreedAt).not.toBeNull();
    });

    it('배송 요청이 빈 칸(" ")이면 없음으로 저장한다', async () => {
      const f = await fixture();
      const response = await send(f, {
        ...f.command,
        shipping: {
          ...shipping,
          phone: '02-123-4567',
          note: ' ',
        },
        consents: { shippingPrivacy: true },
      });
      expect(response.status).toBe(201);
      expect((await saved(f)).order).toMatchObject({
        recipientPhone: '021234567',
        shippingAddress2: '12층',
        shippingNote: null,
      });
    });

    it.each([
      ['동의 없음', { shipping }, 'consents.shippingPrivacy'],
      [
        '동의 false',
        { shipping, consents: { shippingPrivacy: false } },
        'consents.shippingPrivacy',
      ],
      [
        '우편번호 형식',
        {
          shipping: { ...shipping, postalCode: '1234' },
          consents: { shippingPrivacy: true },
        },
        'shipping.postalCode',
      ],
      [
        '전화번호 형식',
        {
          shipping: { ...shipping, phone: '1234' },
          consents: { shippingPrivacy: true },
        },
        'shipping.phone',
      ],
      [
        '없는 지역번호(01)',
        {
          shipping: { ...shipping, phone: '01-123-4567' },
          consents: { shippingPrivacy: true },
        },
        'shipping.phone',
      ],
      [
        '주소 빠짐',
        {
          shipping: { ...shipping, address1: undefined },
          consents: { shippingPrivacy: true },
        },
        'shipping.address1',
      ],
      [
        '상세 주소 빠짐 (2차 QA 16)',
        {
          shipping: { ...shipping, address2: undefined },
          consents: { shippingPrivacy: true },
        },
        'shipping.address2',
      ],
      [
        '상세 주소 빈 칸 (2차 QA 16)',
        {
          shipping: { ...shipping, address2: ' ' },
          consents: { shippingPrivacy: true },
        },
        'shipping.address2',
      ],
    ])('%s이면 400이고 주문을 만들지 않는다', async (_label, extra, path) => {
      const f = await fixture();
      const response = await send(f, { ...f.command, ...extra });
      expectError(response, 400, 'VALIDATION_FAILED');
      expect(
        (
          response.body as {
            error: { details?: { fields?: { path: string }[] } };
          }
        ).error.details?.fields?.map((field) => field.path),
      ).toContain(path);
      expect(
        await context.db
          .select({ id: s.orders.id })
          .from(s.orders)
          .where(eq(s.orders.quoteId, f.quote.id)),
      ).toEqual([]);
    });
  });

  it('변경 중인 견적 옵션이나 고객 본문의 금액을 복사하지 않는다', async () => {
    const f = await fixture();
    await context.db
      .update(s.quoteItems)
      .set({ quantity: 99, materialCode: 'DRAFT_CHANGED' })
      .where(eq(s.quoteItems.quoteId, f.quote.id));
    await send(f, {
      ...f.command,
      total: 1,
      customerId: randomUUID(),
      quantity: 1000,
    }).expect(201);
    const result = await saved(f);
    expect(result.order.totalKrw).toBe(27000);
    expect(result.items.map((row) => row.quantity)).toEqual([10, 10]);
    expect(result.items.every((row) => row.materialCode === 'STD_GREY')).toBe(
      true,
    );
  });

  it('동일 키 재생은 ACCEPTED 상태를 재검사하거나 이력을 추가하지 않는다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const first = await send(f, f.command, key);
    const before = await state(f);
    const replay = await send(
      f,
      { revisionNo: 1, quoteNo: f.quote.quoteNo },
      key,
    );
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect(await state(f)).toEqual(before);
  });

  it('같은 키·다른 내용과 다른 키의 동일 견적 구매를 구분한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, f.command, key).expect(201);
    expectError(
      await send(f, { ...f.command, revisionNo: 2 }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    const otherKey = randomUUID();
    expectError(
      await send(f, f.command, otherKey),
      409,
      'QUOTE_NOT_PURCHASABLE',
    );
    expect(await keyRow(f, otherKey)).toBeUndefined();
    expect((await saved(f)).events).toHaveLength(1);
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s는 본문·소유·키 검사 전에 거부한다',
    async (role) => {
      const f = await fixture();
      await context.db
        .update(s.users)
        .set({ role })
        .where(eq(s.users.id, f.user.id));
      actors.set(f.user.id, { ...f.actor, role });
      expectError(await send(f, {}, ''), 403, 'FORBIDDEN');
    },
  );

  it('사용자 ID·역할 헤더만으로 인증을 우회할 수 없다', async () => {
    const f = await fixture();
    const response = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('X-User-Id', f.user.id)
      .set('X-Role', 'CUSTOMER')
      .send({});
    expectError(response, 401, 'UNAUTHORIZED');
  });

  it.each([
    'DISABLED',
    'INVITED',
    'DELETED',
    'TOKEN_CHANGED',
    'ROLE_CHANGED',
  ] as const)('%s 계정은 저장된 응답도 재생할 수 없다', async (change) => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, f.command, key).expect(201);
    const patch = accountChangePatch(change, 'OPERATOR');
    await context.db
      .update(s.users)
      .set(patch)
      .where(eq(s.users.id, f.user.id));
    expectError(await send(f, f.command, key), 401, 'UNAUTHORIZED');
  });

  it('타인 견적은 누락 키·잘못된 리비전·만료 여부보다 404가 우선한다', async () => {
    const owner = await fixture({ warn: true });
    const other = await fixture();
    await context.db
      .update(s.quotes)
      .set({ expiresAt: new Date(0) })
      .where(eq(s.quotes.id, owner.quote.id));
    expectError(
      await send(
        other,
        { quoteNo: owner.quote.quoteNo, revisionNo: 'bad' },
        '',
      ),
      404,
      'NOT_FOUND',
    );
  });

  it('재생 전에도 견적 소유를 확인한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    await send(f, f.command, key).expect(201);
    const other = await fixture();
    await context.db
      .update(s.quotes)
      .set({ customerId: other.user.id })
      .where(eq(s.quotes.id, f.quote.id));
    expectError(await send(f, f.command, key), 404, 'NOT_FOUND');
  });

  it('삭제되거나 존재하지 않는 견적은 404다', async () => {
    const f = await fixture();
    await context.db
      .update(s.quotes)
      .set({ deletedAt: new Date() })
      .where(eq(s.quotes.id, f.quote.id));
    expectError(await send(f), 404, 'NOT_FOUND');
    expectError(
      await send(f, { quoteNo: 'Q-991231-9999', revisionNo: 1 }),
      404,
      'NOT_FOUND',
    );
  });

  it('소유 견적의 키 누락은 형식 검사보다 먼저 거부한다', async () => {
    const f = await fixture();
    expectError(
      await send(f, { quoteNo: f.quote.quoteNo, revisionNo: 'bad' }, ''),
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  });

  it.each([0, -1, 1.5, '1', null, 2147483648])(
    '잘못된 revisionNo %j는 공통 형식 오류로 보관·재생한다',
    async (revisionNo) => {
      const f = await fixture();
      const key = randomUUID();
      const body = { quoteNo: f.quote.quoteNo, revisionNo };
      const first = await send(f, body, key);
      expectError(first, 400, 'VALIDATION_FAILED');
      expect(first.body as unknown).toMatchObject({
        error: { details: { fields: [{ path: 'revisionNo' }] } },
      });
      const replay = await send(f, body, key);
      expect(replay.status).toBe(400);
      expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
      expect(replay.body as unknown).toEqual(first.body as unknown);
      expectError(await send(f, f.command, key), 409, 'IDEMPOTENCY_KEY_REUSED');
    },
  );

  it.each(['true', 1, null])(
    'WARN 동의 값 %j를 boolean으로 강제 변환하지 않는다',
    async (acknowledgeDfmWarnings) => {
      const f = await fixture();
      expectError(
        await send(f, { ...f.command, acknowledgeDfmWarnings }),
        400,
        'VALIDATION_FAILED',
      );
    },
  );

  it('키 길이 128자는 허용하고 129자는 거부한다', async () => {
    const f = await fixture();
    const before = await state(f);
    expectError(
      await send(f, f.command, 'x'.repeat(129)),
      400,
      'VALIDATION_FAILED',
    );
    expect(await state(f)).toEqual(before);
    await send(f, f.command, 'x'.repeat(128)).expect(201);
  });

  it.each(['DRAFT', 'IN_REVIEW', 'ACCEPTED', 'REJECTED'] as const)(
    '%s 견적은 구매하지 않는다',
    async (status) => {
      const f = await fixture();
      const key = randomUUID();
      await context.db
        .update(s.quotes)
        .set({ status })
        .where(eq(s.quotes.id, f.quote.id));
      const before = await state(f);
      expectError(await send(f, f.command, key), 409, 'QUOTE_NOT_PURCHASABLE');
      expect(await state(f)).toEqual(before);
      expect(await keyRow(f, key)).toBeUndefined();
    },
  );

  it.each(['QUOTED', 'EXPIRED'] as const)(
    '%s의 만료는 리비전 불일치·WARN보다 우선한다',
    async (status) => {
      const f = await fixture({ warn: true });
      await context.db
        .update(s.quotes)
        .set({ status, expiresAt: new Date(0) })
        .where(eq(s.quotes.id, f.quote.id));
      expectError(
        await send(f, { ...f.command, revisionNo: 2 }),
        410,
        'QUOTE_EXPIRED',
      );
    },
  );

  it('유효한 견적의 오래된 리비전은 거부한다', async () => {
    const f = await fixture();
    expectError(
      await send(f, { ...f.command, revisionNo: 2 }),
      409,
      'QUOTE_REVISION_CHANGED',
    );
  });

  it.each([21999, 22000, 22001])(
    '부가세 포함 합계 %i원의 최소 주문 경계를 확인한다 (4차 QA 7번)',
    async (totalWithVat) => {
      const f = await fixture();
      const total = totalWithVat - 2000;
      await context.db
        .update(s.quoteRevisions)
        .set({ totalKrw: total, vatKrw: 2000 })
        .where(eq(s.quoteRevisions.id, f.revision.id));
      const response = await send(f);
      if (totalWithVat < 22000) {
        expectError(response, 409, 'MINIMUM_ORDER_NOT_MET');
        expect(response.body as unknown).toMatchObject({
          error: {
            details: {
              total,
              totalWithVat,
              shortfallKrw: 22000 - totalWithVat,
            },
          },
        });
      } else expect(response.status).toBe(201);
    },
  );

  it.each([
    [30000, 25000, 409],
    [10000, 15000, 201],
  ])(
    '최소 주문 금액은 그 리비전 정책 값(%i원)을 따른다 (S15P31D110-282)',
    async (minimum, total, status) => {
      const f = await fixture();
      await context.db
        .update(s.pricingPolicies)
        .set({
          snapshot: {
            ...samplePricingPolicy,
            settings: {
              ...samplePricingPolicy.settings,
              PRICING: {
                ...samplePricingPolicy.settings.PRICING,
                minimum_order_krw: minimum,
              },
            },
          },
        })
        .where(eq(s.pricingPolicies.id, f.revision.pricingPolicyId));
      await context.db
        .update(s.quoteRevisions)
        .set({ totalKrw: total, vatKrw: total / 10 })
        .where(eq(s.quoteRevisions.id, f.revision.id));
      const response = await send(f);
      expect(response.status).toBe(status);
      const totalWithVat = total + total / 10;
      if (status === 409)
        expect(response.body as unknown).toMatchObject({
          error: {
            code: 'MINIMUM_ORDER_NOT_MET',
            details: {
              total,
              totalWithVat,
              shortfallKrw: minimum - totalWithVat,
            },
          },
        });
    },
  );

  it('시나리오 12: 합계 7,920원(샘플 Q01, 부가세 포함) 견적은 409, 부족액 14,080원, 견적은 QUOTED 그대로', async () => {
    const f = await fixture();
    await context.db
      .update(s.quoteRevisions)
      .set({ totalKrw: 7200, vatKrw: 720 })
      .where(eq(s.quoteRevisions.id, f.revision.id));
    const before = await state(f);
    const response = await send(f);
    expectError(response, 409, 'MINIMUM_ORDER_NOT_MET');
    expect(response.body as unknown).toMatchObject({
      error: {
        details: { total: 7200, totalWithVat: 7920, shortfallKrw: 14080 },
      },
    });
    expect(await state(f)).toEqual(before);
    expect(before?.quote_status).toBe('QUOTED');
  });

  it('부가세를 포함해 2만원이어도 공급가 미달이면 거부한다', async () => {
    const f = await fixture();
    await context.db
      .update(s.quoteRevisions)
      .set({ totalKrw: 19000, vatKrw: 1900 })
      .where(eq(s.quoteRevisions.id, f.revision.id));
    expectError(await send(f), 409, 'MINIMUM_ORDER_NOT_MET');
  });

  it('WARN 미동의는 롤백하고 동의한 재시도는 실제 경고 코드·시각을 저장한다', async () => {
    const f = await fixture({ warn: true });
    const key = randomUUID();
    const before = await state(f);
    const denied = await send(f, f.command, key);
    expectError(denied, 422, 'DFM_WARN_NOT_ACKNOWLEDGED');
    expect(denied.body as unknown).toMatchObject({
      error: { details: { items: [{ itemNo: 1, ruleCodes: ['MIN_WALL'] }] } },
    });
    expect(await state(f)).toEqual(before);
    expect(await keyRow(f, key)).toBeUndefined();
    await send(f, { ...f.command, acknowledgeDfmWarnings: true }, key).expect(
      201,
    );
    const result = await saved(f);
    expect(result.order.dfmWarnAcknowledgedAt).toBeInstanceOf(Date);
    expect(result.items.map((row) => row.acknowledgedWarnRules)).toEqual([
      ['MIN_WALL'],
      [],
    ]);
  });

  it('WARN이 없으면 동의 true여도 경고 시각과 목록은 만들지 않는다', async () => {
    const f = await fixture();
    await send(f, { ...f.command, acknowledgeDfmWarnings: true }).expect(201);
    const result = await saved(f);
    expect(result.order.dfmWarnAcknowledgedAt).toBeNull();
    expect(
      result.items.every((row) => row.acknowledgedWarnRules.length === 0),
    ).toBe(true);
  });

  it('집계 FAIL이어도 실제 WARN을 확인하고 중복 경고 코드는 한 번만 저장한다', async () => {
    const f = await fixture({ warn: true });
    await context.db
      .update(s.quoteRevisionItems)
      .set({ dfmVerdict: 'FAIL' })
      .where(eq(s.quoteRevisionItems.id, item(f).id));
    await context.db.insert(s.dfmResults).values([
      {
        id: randomUUID(),
        quoteRevisionItemId: item(f).id,
        ruleCode: 'MIN_WALL',
        verdict: 'WARN',
      },
      {
        id: randomUUID(),
        quoteRevisionItemId: item(f).id,
        ruleCode: 'OVERHANG',
        verdict: 'WARN',
      },
      {
        id: randomUUID(),
        quoteRevisionItemId: item(f).id,
        ruleCode: 'MESH_ERROR',
        verdict: 'PASS',
      },
    ]);
    expectError(await send(f), 422, 'DFM_WARN_NOT_ACKNOWLEDGED');
    await send(f, { ...f.command, acknowledgeDfmWarnings: true }).expect(201);
    expect((await saved(f)).items[0]?.acknowledgedWarnRules).toEqual([
      'MIN_WALL',
      'OVERHANG',
    ]);
  });

  it('핀 없는 미세 피처 안내(동의 제외 WARN)만 있으면 동의 없이 주문하고 확인 목록에 넣지 않는다 (DFM-11)', async () => {
    const f = await fixture();
    await context.db.insert(s.dfmResults).values({
      id: randomUUID(),
      quoteRevisionItemId: item(f).id,
      ruleCode: 'MIN_FEATURE',
      verdict: 'WARN',
      ackRequired: false,
    });
    await send(f).expect(201);
    const result = await saved(f);
    expect(result.order.dfmWarnAcknowledgedAt).toBeNull();
    expect(
      result.items.every((row) => row.acknowledgedWarnRules.length === 0),
    ).toBe(true);
  });

  it('동의 제외 WARN과 다른 WARN이 함께 있으면 다른 WARN만 동의 대상이다', async () => {
    const f = await fixture({ warn: true });
    await context.db.insert(s.dfmResults).values({
      id: randomUUID(),
      quoteRevisionItemId: item(f).id,
      ruleCode: 'MIN_FEATURE',
      verdict: 'WARN',
      ackRequired: false,
    });
    const denied = await send(f);
    expectError(denied, 422, 'DFM_WARN_NOT_ACKNOWLEDGED');
    expect(denied.body as unknown).toMatchObject({
      error: { details: { items: [{ itemNo: 1, ruleCodes: ['MIN_WALL'] }] } },
    });
    await send(f, { ...f.command, acknowledgeDfmWarnings: true }).expect(201);
    expect((await saved(f)).items[0]?.acknowledgedWarnRules).toEqual([
      'MIN_WALL',
    ]);
  });

  it.each(['INVALID', 'UPLOADING', 'DELETED', 'COPYING'] as const)(
    '두 번째 파일의 %s 오류도 주문 전체를 막는다',
    async (mode) => {
      const f = await fixture();
      let patch: Partial<typeof s.uploadedFiles.$inferInsert>;
      if (mode === 'DELETED') patch = { deletedAt: new Date() };
      // complete가 선점하고 복사하는 중: UPLOADED인데 키가 없다 (ERD 3.2)
      else if (mode === 'COPYING') patch = { storageKey: null };
      else patch = { status: mode };
      await context.db
        .update(s.uploadedFiles)
        .set(patch)
        .where(eq(s.uploadedFiles.id, file(f, 1).id));
      const before = await state(f);
      const response = await send(f);
      // ERD 1.9 판정 (S15P31D110-274): 업로드 중·복사 중은 409 FILE_NOT_READY
      const [status, code] = {
        INVALID: [422, 'FILE_INVALID'],
        UPLOADING: [409, 'FILE_NOT_READY'],
        DELETED: [410, 'FILE_DELETED'],
        COPYING: [409, 'FILE_NOT_READY'],
      }[mode] as [number, string];
      expectError(response, status, code);
      expect(response.body as unknown).toMatchObject({
        error: { details: { itemNo: 3 } },
      });
      expect(await state(f)).toEqual(before);
    },
  );

  it('다른 고객 소유의 파일은 사용할 수 없다', async () => {
    const f = await fixture();
    const other = await fixture();
    await context.db
      .update(s.uploadedFiles)
      .set({ ownerId: other.user.id })
      .where(eq(s.uploadedFiles.id, file(f).id));
    expectError(await send(f), 404, 'NOT_FOUND');
  });

  it.each([false, true])(
    'INCH 파일은 mm 출력 파일 존재 여부 %s로 판정한다',
    async (converted) => {
      const f = await fixture();
      await context.db
        .update(s.uploadedFiles)
        .set({ unit: 'INCH' })
        .where(eq(s.uploadedFiles.id, file(f).id));
      const id = randomUUID();
      await context.db.insert(s.meshAnalyses).values({
        id,
        analysisKey: randomUUID(),
        analyzerVersion: 'fixture',
        settingsHash: 'a'.repeat(64),
        unit: 'INCH',
        measuredTarget: 'ORIGINAL',
        repairStatus: 'FAILED',
        outputStorageKey: converted ? 'fixture/mm.stl' : null,
      });
      await context.db
        .update(s.quoteRevisionItems)
        .set({ outputMeshAnalysisId: id })
        .where(eq(s.quoteRevisionItems.id, item(f).id));
      const response = await send(f);
      if (converted) {
        expect(response.status).toBe(201);
        expect((await saved(f)).items[0]?.outputMeshAnalysisId).toBe(id);
      } else expectError(response, 409, 'UNIT_CONVERSION_REQUIRED');
    },
  );

  it.each([
    'totalKrw',
    'itemsTotalKrw',
    'vatKrw',
    'leadTimeBusinessDays',
  ] as const)('누락된 확정 %s를 0으로 채우지 않고 롤백한다', async (field) => {
    const f = await fixture();
    await context.db
      .update(s.quoteRevisions)
      .set({ [field]: null })
      .where(eq(s.quoteRevisions.id, f.revision.id));
    const before = await state(f);
    const key = randomUUID();
    expectError(await send(f, f.command, key), 500, 'INTERNAL_ERROR');
    expect(await state(f)).toEqual(before);
    expect(await keyRow(f, key)).toBeUndefined();
  });

  it('확정 품목 합계 불일치는 주문 저장 전체를 롤백한다', async () => {
    const f = await fixture();
    await context.db
      .update(s.quoteRevisions)
      .set({ itemsTotalKrw: 27001 })
      .where(eq(s.quoteRevisions.id, f.revision.id));
    const before = await state(f);
    expectError(await send(f), 500, 'INTERNAL_ERROR');
    expect(await state(f)).toEqual(before);
  });

  it('리비전 품목의 견적 관계가 깨지면 복사하지 않는다', async () => {
    const f = await fixture();
    const other = await fixture();
    await context.db
      .update(s.quoteRevisionItems)
      .set({ quoteId: other.quote.id, quoteItemId: item(other).quoteItemId })
      .where(eq(s.quoteRevisionItems.id, item(f).id));
    const before = await state(f);
    expectError(await send(f), 500, 'INTERNAL_ERROR');
    expect(await state(f)).toEqual(before);
  });

  it('희망 납기를 품목에 복사하고 현재 기준 납기 위험을 표시한다', async () => {
    const f = await fixture({ dueDate: new Date('2020-01-01T00:00:00Z') });
    await context.db
      .insert(s.policySettings)
      .values({ key: 'CALENDAR', value: { holidays: [] } })
      .onConflictDoNothing();
    const response = await send(f);
    expect(response.status).toBe(201);
    expect((response.body as OrderCreated).reviewFlags).toEqual([
      'DUE_DATE_AT_RISK',
    ]);
    expect(
      (await saved(f)).items.every((row) =>
        row.requestedDueDate?.toISOString().startsWith('2020-01-01'),
      ),
    ).toBe(true);
  });

  it('희망 납기를 비우고 주문하면 주문일 기준 제작 기간 뒤 날짜를 희망 납기로 저장한다 (5차 QA)', async () => {
    const f = await fixture();
    expect(f.revision.requestedDueDate).toBeNull();
    const response = await send(f);
    expect(response.status).toBe(201);
    expect((response.body as OrderCreated).reviewFlags).toEqual([]);
    const { bizDate } = (
      await context.pool.query<{ bizDate: string }>(
        `SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text AS "bizDate"`,
      )
    ).rows[0]!;
    const [calendar] = await context.db
      .select({ value: s.policySettings.value })
      .from(s.policySettings)
      .where(eq(s.policySettings.key, 'CALENDAR'));
    const holidays = (calendar?.value.holidays as string[] | undefined) ?? [];
    const expected = expectedDueDate(
      bizDate,
      f.revision.leadTimeBusinessDays!,
      holidays,
    );
    const { items } = await saved(f);
    expect(
      items.map((row) => row.requestedDueDate?.toISOString().slice(0, 10)),
    ).toEqual(items.map(() => expected));
    const [revision] = await context.db
      .select({ requestedDueDate: s.quoteRevisions.requestedDueDate })
      .from(s.quoteRevisions)
      .where(eq(s.quoteRevisions.id, f.revision.id));
    const [quote] = await context.db
      .select({ requestedDueDate: s.quotes.requestedDueDate })
      .from(s.quotes)
      .where(eq(s.quotes.id, f.quote.id));
    expect(revision?.requestedDueDate?.toISOString().slice(0, 10)).toBe(
      expected,
    );
    expect(quote?.requestedDueDate?.toISOString().slice(0, 10)).toBe(expected);
  });

  it('동일 고객이 동일 조건의 새로운 견적 번호로 추가 주문할 수 있다', async () => {
    const a = await fixture();
    const b = await fixture({ owner: a.user });
    const responses = await Promise.all([send(a), send(b)]);
    expect(responses.map((r) => r.status)).toEqual([201, 201]);
    expect((responses[0]?.body as OrderCreated).orderNo).not.toBe(
      (responses[1]?.body as OrderCreated).orderNo,
    );
  });

  it('다른 고객의 동일 조건 주문도 각각 생성한다', async () => {
    const a = await fixture();
    const b = await fixture();
    const responses = await Promise.all([send(a), send(b)]);
    expect(responses.map((r) => r.status)).toEqual([201, 201]);
  });

  it('시나리오 3: 다른 키의 동일 견적 동시 요청은 한 번만 구매한다', async () => {
    const f = await fixture();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => send(f)),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(4);
    for (const response of responses.filter((r) => r.status === 409))
      expectError(response, 409, 'QUOTE_NOT_PURCHASABLE');
    expect((await saved(f)).events).toHaveLength(1);
  });

  it('시나리오 3: 같은 키 동시 요청은 처리 중 409 또는 최초 응답만, 끝난 뒤 재전송은 처음 응답', async () => {
    const f = await fixture();
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => send(f, f.command, key)),
    );
    for (const response of responses.filter((r) => r.status !== 201))
      expectError(response, 409, 'IDEMPOTENCY_KEY_IN_PROGRESS');
    const created = responses.filter((r) => r.status === 201);
    const [first] = created.filter(
      (r) => r.headers['idempotent-replayed'] === undefined,
    );
    expect(first).toBeDefined();
    for (const response of created)
      expect(response.body as unknown).toEqual(first!.body as unknown);
    const replay = await send(f, f.command, key).expect(201);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first!.body as unknown);
    const orders = await context.db
      .select({ id: s.orders.id })
      .from(s.orders)
      .where(eq(s.orders.quoteId, f.quote.id));
    expect(orders).toHaveLength(1);
    expect((await saved(f)).events).toHaveLength(1);
  });

  it('시나리오 3: 같은 키 요청이 처리 중이면 409 IDEMPOTENCY_KEY_IN_PROGRESS, 끝난 뒤 재전송은 처음 응답', async () => {
    const f = await fixture();
    const key = randomUUID();
    // 첫 요청을 주문 저장 직전에 시험이 쥔 잠금으로 붙잡는다. 409를 확인한 뒤 풀어 시간에 기대지 않는다
    const lock = 195003;
    await context.pool.query(
      `CREATE FUNCTION creation_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN SET LOCAL lock_timeout = '20s'; PERFORM pg_advisory_xact_lock(${lock}); RETURN NEW; END $$`,
    );
    await context.pool.query(
      'CREATE TRIGGER creation_hold BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION creation_hold()',
    );
    const holder = await context.pool.connect();
    let first: request.Response;
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [lock]);
      const pending = send(f, f.command, key).then((response) => response);
      // 첫 요청이 키를 잡고 주문 저장에서 잠금을 기다릴 때까지
      const waiting = async () =>
        (
          await context.pool.query(
            "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND NOT granted",
            [lock],
          )
        ).rowCount;
      for (let i = 0; i < 500 && !(await waiting()); i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await waiting()).toBe(1);
      expectError(
        await send(f, f.command, key),
        409,
        'IDEMPOTENCY_KEY_IN_PROGRESS',
      );
      await holder.query('SELECT pg_advisory_unlock($1)', [lock]);
      first = await pending;
    } finally {
      await holder.query('SELECT pg_advisory_unlock_all()');
      holder.release();
      await context.pool.query('DROP TRIGGER creation_hold ON orders');
      await context.pool.query('DROP FUNCTION creation_hold()');
    }
    expect(first.status).toBe(201);
    const replay = await send(f, f.command, key).expect(201);
    expect(replay.headers['idempotent-replayed'] as unknown).toBe('true');
    expect(replay.body as unknown).toEqual(first.body as unknown);
    expect((await saved(f)).events).toHaveLength(1);
  }, 30_000);

  it('인증과 소유 확인 후 계정이 바뀌면 잠금 단계에서 거부한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const execute = idempotency.execute.bind(idempotency);
    const spy = jest
      .spyOn(idempotency, 'execute')
      .mockImplementationOnce(async (req, work) => {
        await context.db
          .update(s.users)
          .set({ tokenVersion: 1 })
          .where(eq(s.users.id, f.user.id));
        return execute(req, work);
      });
    try {
      const before = await state(f);
      expectError(await send(f, f.command, key), 401, 'UNAUTHORIZED');
      expect(await state(f)).toEqual(before);
      expect(await keyRow(f, key)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    'orders',
    'order_items',
    'order_status_events',
    'notifications',
    'quotes',
    'idempotency_keys',
  ] as const)(
    '%s 저장 실패는 발번·주문·품목·이력·견적 변경을 함께 취소한다',
    async (table) => {
      const f = await fixture();
      const key = randomUUID();
      const before = await state(f);
      let condition = 'true';
      if (table === 'idempotency_keys')
        condition = "NEW.key = TG_ARGV[0] AND NEW.status = 'COMPLETED'";
      else if (table === 'quotes')
        condition = "NEW.id::text = TG_ARGV[0] AND NEW.status = 'ACCEPTED'";
      const argument = table === 'idempotency_keys' ? key : f.quote.id;
      await context.pool.query(
        `CREATE FUNCTION creation_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'test write failure'; END IF; RETURN NEW; END $$`,
      );
      await context.pool.query(
        `CREATE TRIGGER creation_test_fail BEFORE ${['quotes', 'idempotency_keys'].includes(table) ? 'UPDATE' : 'INSERT'} ON ${table} FOR EACH ROW EXECUTE FUNCTION creation_test_fail('${argument}')`,
      );
      try {
        expectError(await send(f, f.command, key), 500, 'INTERNAL_ERROR');
        expect(await state(f)).toEqual(before);
        expect(await keyRow(f, key)).toBeUndefined();
        expect(
          (
            await context.db
              .select()
              .from(s.users)
              .where(eq(s.users.id, f.user.id))
          )[0]?.id,
        ).toBe(f.user.id);
      } finally {
        await context.pool.query(`DROP TRIGGER creation_test_fail ON ${table}`);
        await context.pool.query('DROP FUNCTION creation_test_fail()');
      }
      await send(f, f.command, key).expect(201);
    },
  );
  it('빠른 소유 확인 후 견적 소유가 바뀌어도 잠금 단계에서 거부한다', async () => {
    const f = await fixture();
    const other = await fixture();
    const key = randomUUID();
    const execute = idempotency.execute.bind(idempotency);
    const spy = jest
      .spyOn(idempotency, 'execute')
      .mockImplementationOnce(async (req, work) => {
        await context.db
          .update(s.quotes)
          .set({ customerId: other.user.id })
          .where(eq(s.quotes.id, f.quote.id));
        return execute(req, work);
      });
    try {
      expectError(await send(f, f.command, key), 404, 'NOT_FOUND');
      expect(
        await context.db
          .select()
          .from(s.orders)
          .where(eq(s.orders.quoteId, f.quote.id)),
      ).toHaveLength(0);
      expect(await keyRow(f, key)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('과거 리비전의 WARN은 새 확정 리비전 구매를 막지 않는다', async () => {
    const f = await fixture({ warn: true });
    const revisionId = randomUUID();
    await context.db
      .insert(s.quoteRevisions)
      .values({ ...f.revision, id: revisionId, revisionNo: 2 });
    await context.db.insert(s.quoteRevisionItems).values(
      f.revisionItems.map((row) => ({
        ...row,
        id: randomUUID(),
        quoteRevisionId: revisionId,
        dfmVerdict: 'PASS' as const,
      })),
    );
    await context.db
      .update(s.quotes)
      .set({ currentRevisionNo: 2 })
      .where(eq(s.quotes.id, f.quote.id));
    await send(f, { ...f.command, revisionNo: 2 }).expect(201);
    expect((await saved(f)).order.dfmWarnAcknowledgedAt).toBeNull();
  });

  it('발번 9999 이후에는 10000을 발급하며 자르지 않는다', async () => {
    const f = await fixture();
    const result = await context.pool.query<{ biz: string }>(
      "SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date::text AS biz",
    );
    const biz = result.rows[0]?.biz;
    if (!biz) throw new Error('fixture business date missing');
    await context.pool.query(
      "INSERT INTO daily_sequences(prefix,biz_date,last_value) VALUES('ORD',$1,9999) ON CONFLICT(prefix,biz_date) DO UPDATE SET last_value=9999",
      [biz],
    );
    const response = await send(f);
    expect(response.status).toBe(201);
    expect((response.body as OrderCreated).orderNo).toMatch(/-10000$/);
  });

  it('멱등성 응답 확정의 소유 토큰을 잃으면 주문 전체를 롤백한다', async () => {
    const f = await fixture();
    const key = randomUUID();
    const before = await state(f);
    await context.pool.query(
      `CREATE FUNCTION creation_owner_loss() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id::text = TG_ARGV[0] AND NEW.status = 'ACCEPTED' THEN UPDATE idempotency_keys SET owner_token = gen_random_uuid() WHERE scope_id::text = TG_ARGV[1] AND key = TG_ARGV[2]; END IF; RETURN NEW; END $$`,
    );
    await context.pool.query(
      `CREATE TRIGGER creation_owner_loss BEFORE UPDATE ON quotes FOR EACH ROW EXECUTE FUNCTION creation_owner_loss('${f.quote.id}','${f.user.id}','${key}')`,
    );
    try {
      expectError(
        await send(f, f.command, key),
        409,
        'IDEMPOTENCY_KEY_IN_PROGRESS',
      );
      expect(await state(f)).toEqual(before);
      expect(await keyRow(f, key)).toBeUndefined();
    } finally {
      await context.pool.query('DROP TRIGGER creation_owner_loss ON quotes');
      await context.pool.query('DROP FUNCTION creation_owner_loss()');
    }
    await send(f, f.command, key).expect(201);
  });

  it.each([1, 100])(
    '교착 발생 횟수 상한 %i에서 자동 재시도는 최대 한 번이다',
    async (threshold) => {
      const f = await fixture();
      const key = randomUUID();
      const before = await state(f);
      // PostgreSQL sequence는 롤백되지 않으므로 오류 주입 횟수를 별도로 관측한다.
      await context.pool.query('CREATE SEQUENCE creation_deadlock_count');
      await context.pool.query(
        `CREATE FUNCTION creation_deadlock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('creation_deadlock_count') <= TG_ARGV[0]::int THEN RAISE EXCEPTION 'test deadlock' USING ERRCODE = '40P01'; END IF; RETURN NEW; END $$`,
      );
      await context.pool.query(
        `CREATE TRIGGER creation_deadlock BEFORE INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION creation_deadlock('${threshold}')`,
      );
      try {
        const response = await send(f, f.command, key);
        if (threshold === 1) {
          expect(response.status).toBe(201);
          expect((await saved(f)).events).toHaveLength(1);
        } else {
          expectError(response, 500, 'INTERNAL_ERROR');
          expect(await state(f)).toEqual(before);
          const result = await context.pool.query<{ attempts: string }>(
            'SELECT last_value::text AS attempts FROM creation_deadlock_count',
          );
          expect(result.rows[0]?.attempts).toBe('2');
          expect(await keyRow(f, key)).toBeUndefined();
        }
      } finally {
        await context.pool.query(
          'DROP TRIGGER creation_deadlock ON order_items',
        );
        await context.pool.query('DROP FUNCTION creation_deadlock()');
        await context.pool.query('DROP SEQUENCE creation_deadlock_count');
      }
    },
  );
});
