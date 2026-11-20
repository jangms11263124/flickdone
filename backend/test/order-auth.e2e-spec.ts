import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { refreshResponseSchema } from '../src/auth/auth.controller';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import { errorResponseSchema } from '../src/common/openapi';
import { IdempotencyService } from '../src/common/idempotency.service';
import * as s from '../src/db/schema';
import { statusEventResponseSchema } from '../src/orders/orders.controller';
import { accountChangePatch } from './support/order-account-change';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  markPaid,
  orderAuthState,
  registerAndLogin,
  transition,
} from './support/order-auth.fixture';
import type {
  OrderAuthHarness,
  OrderLogin,
} from './support/order-auth.fixture';

const targets = ['REVIEWING', 'QUEUED'] as const;
const invalidTokens = [
  'MISSING',
  'BASIC',
  'BROKEN',
  'TAMPERED',
  'EXPIRED',
  'WRONG_SIGNATURE',
  'INTERNAL_ID',
  'MISSING_VERSION',
] as const;

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(errorResponseSchema.parse(response.body).error.code).toBe(code);
}

async function invalidAuthorization(
  harness: OrderAuthHarness,
  staff: OrderLogin,
  kind: (typeof invalidTokens)[number],
): Promise<string | undefined> {
  const claims = { sub: staff.user.publicId, tv: staff.user.tokenVersion };
  switch (kind) {
    case 'MISSING':
      return undefined;
    case 'BASIC':
      return `Basic ${randomBytes(12).toString('base64')}`;
    case 'BROKEN':
      return 'Bearer invalid-jwt';
    case 'TAMPERED': {
      const parts = staff.session.accessToken.split('.');
      parts[2] = randomBytes(32).toString('base64url');
      return `Bearer ${parts.join('.')}`;
    }
    case 'EXPIRED':
      return `Bearer ${await harness.jwt.signAsync(claims, { expiresIn: -1 })}`;
    case 'WRONG_SIGNATURE':
      return `Bearer ${await harness.jwt.signAsync(claims, { secret: randomBytes(32) })}`;
    case 'INTERNAL_ID':
      return `Bearer ${await harness.jwt.signAsync({ ...claims, sub: staff.user.id })}`;
    case 'MISSING_VERSION':
      return `Bearer ${await harness.jwt.signAsync({ sub: staff.user.publicId })}`;
  }
}

describe('Jira 45 실제 로그인 JWT → 주문 검토·제작 대기 연동', () => {
  let harness: OrderAuthHarness;

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
  });

  beforeEach(async () => {
    // 이 suite만 사용하는 일회용 DB에서 인증 호출 제한 데이터를 초기화한다.
    await harness.db.delete(s.rateLimitCounters);
    await harness.db.delete(s.loginAttempts);
  });

  afterAll(async () => {
    await harness?.close();
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s의 실제 로그인·갱신 토큰으로 주문 생성→검토→제작 대기를 진행한다',
    async (role) => {
      const fixture = await authenticatedOrder(harness, 'REVIEWING', role);
      const payload = await harness.jwt.verifyAsync<{ sub: string }>(
        fixture.staff.session.accessToken,
      );
      expect(payload.sub).toBe(fixture.staff.user.publicId);
      const initial = await orderAuthState(harness, fixture);
      expect(initial.order?.customerId).toBe(fixture.customer.user.id);
      expect(initial.events[0]?.actorUserId).toBe(fixture.customer.user.id);
      const reviewKey = randomUUID();
      const reviewed = await transition(
        harness,
        fixture,
        fixture.staff.authorization,
        reviewKey,
      ).expect(201);
      expect(statusEventResponseSchema.parse(reviewed.body)).toMatchObject({
        seq: 2,
        fromStatus: 'RECEIVED',
        toStatus: 'REVIEWING',
        applied: true,
      });
      const refresh = await request(harness.app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .set('X-Auth-Audience', fixture.staff.audience)
        .set('Cookie', fixture.staff.refreshCookie)
        .expect(200);
      const renewed = refreshResponseSchema.parse(refresh.body);
      const authorization = `Bearer ${renewed.accessToken}`;
      const replay = await transition(
        harness,
        fixture,
        authorization,
        reviewKey,
      ).expect(201);
      expect(replay.get('Idempotent-Replayed')).toBe('true');
      expect(replay.body as unknown).toEqual(reviewed.body as unknown);
      expect((await orderAuthState(harness, fixture)).events).toHaveLength(2);
      const queued = { ...fixture, target: 'QUEUED' as const };
      const queueKey = randomUUID();
      expectError(
        await transition(harness, queued, authorization, queueKey),
        409,
        'PAYMENT_REQUIRED',
      );
      await markPaid(harness, fixture.orderId);
      await transition(harness, queued, authorization, queueKey).expect(201);
      const final = await orderAuthState(harness, fixture);
      expect(final.order).toMatchObject({
        status: 'QUEUED',
        paymentStatus: 'PAID',
      });
      expect(final.order?.productionStartedAt).toBeInstanceOf(Date);
      expect(final.events.map((event) => event.seq)).toEqual([1, 2, 3]);
      expect(
        final.events
          .slice(1)
          .every(
            (event) =>
              event.actorUserId === fixture.staff.user.id &&
              event.source === 'WEB',
          ),
      ).toBe(true);
    },
  );

  it.each(
    targets.flatMap((target) =>
      invalidTokens.map((kind) => ({ target, kind })),
    ),
  )(
    '$target: $kind 토큰을 거절하고 주문·이력·멱등성 저장을 바꾸지 않는다',
    async ({ target, kind }) => {
      const fixture = await authenticatedOrder(harness, target);
      const before = await orderAuthState(harness, fixture);
      const authorization = await invalidAuthorization(
        harness,
        fixture.staff,
        kind,
      );
      const response = await transition(
        harness,
        fixture,
        authorization,
        randomUUID(),
      );
      const code =
        kind === 'MISSING' || kind === 'BASIC'
          ? 'LOGIN_REQUIRED'
          : 'UNAUTHORIZED';
      expectError(response, 401, code);
      expect(await orderAuthState(harness, fixture)).toEqual(before);
    },
  );

  it.each(targets)(
    '%s: 고객 JWT나 임의 사용자 헤더로 운영자 권한을 얻지 못한다',
    async (target) => {
      const fixture = await authenticatedOrder(harness, target);
      const before = await orderAuthState(harness, fixture);
      const path = `/api/v1/orders/${fixture.orderNo}/status-events`;
      const forged = await request(harness.app.getHttpServer())
        .post(path)
        .set('Authorization', fixture.customer.authorization)
        .set('X-User-Id', fixture.staff.user.id)
        .set('X-Role', 'ADMIN')
        .set('Idempotency-Key', 'x'.repeat(129))
        .send({
          toStatus: target,
          userId: fixture.staff.user.id,
          role: 'ADMIN',
        });
      expectError(forged, 403, 'FORBIDDEN');
      const missing = await request(harness.app.getHttpServer())
        .post(path)
        .set('X-User-Id', fixture.staff.user.id)
        .set('X-Role', 'ADMIN')
        .send({ toStatus: target });
      expectError(missing, 401, 'LOGIN_REQUIRED');
      expect(await orderAuthState(harness, fixture)).toEqual(before);
    },
  );

  it.each(
    targets.flatMap((target) =>
      (
        [
          'DISABLED',
          'INVITED',
          'DELETED',
          'TOKEN_CHANGED',
          'ROLE_CHANGED',
        ] as const
      ).map((change) => ({ target, change })),
    ),
  )(
    '$target: $change 계정에는 같은 키의 성공 응답도 재생하지 않는다',
    async ({ target, change }) => {
      const fixture = await authenticatedOrder(harness, target);
      const key = randomUUID();
      await transition(
        harness,
        fixture,
        fixture.staff.authorization,
        key,
      ).expect(201);
      const before = await orderAuthState(harness, fixture);
      await harness.db
        .update(s.users)
        .set(accountChangePatch(change, 'CUSTOMER'))
        .where(eq(s.users.id, fixture.staff.user.id));
      const response = await transition(
        harness,
        fixture,
        fixture.staff.authorization,
        key,
      );
      const status = change === 'ROLE_CHANGED' ? 403 : 401;
      const code = change === 'ROLE_CHANGED' ? 'FORBIDDEN' : 'UNAUTHORIZED';
      expectError(response, status, code);
      expect(response.get('Idempotent-Replayed')).toBeUndefined();
      expect(await orderAuthState(harness, fixture)).toEqual(before);
    },
  );

  it.each(
    targets.flatMap((target) =>
      (['DISABLED', 'TOKEN_CHANGED', 'ROLE_CHANGED'] as const).map(
        (change) => ({ target, change }),
      ),
    ),
  )(
    '$target: JWT 인증 직후 $change로 바뀌어도 트랜잭션에서 거절한다',
    async ({ target, change }) => {
      const fixture = await authenticatedOrder(harness, target);
      const before = await orderAuthState(harness, fixture);
      const idempotency = harness.app.get(IdempotencyService);
      const execute = idempotency.execute.bind(idempotency);
      const spy = jest
        .spyOn(idempotency, 'execute')
        .mockImplementationOnce(async (input, work) => {
          await harness.db
            .update(s.users)
            .set(accountChangePatch(change, 'CUSTOMER'))
            .where(eq(s.users.id, fixture.staff.user.id));
          return execute(input, work);
        });
      try {
        expectError(
          await transition(
            harness,
            fixture,
            fixture.staff.authorization,
            randomUUID(),
          ),
          401,
          'UNAUTHORIZED',
        );
        expect(await orderAuthState(harness, fixture)).toEqual(before);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(targets)(
    '%s: 같은 키라도 다른 운영자의 요청은 별도로 기록한다',
    async (target) => {
      const fixture = await authenticatedOrder(harness, target);
      const admin = await registerAndLogin(harness, 'ADMIN');
      const key = randomUUID();
      await transition(
        harness,
        fixture,
        fixture.staff.authorization,
        key,
      ).expect(201);
      const duplicate = await transition(
        harness,
        fixture,
        admin.authorization,
        key,
      ).expect(200);
      expect(statusEventResponseSchema.parse(duplicate.body)).toMatchObject({
        applied: false,
        notAppliedReason: 'DUPLICATE',
      });
      expect(duplicate.get('Idempotent-Replayed')).toBeUndefined();
      const state = await orderAuthState(harness, fixture);
      expect(state.events.at(-1)?.actorUserId).toBe(admin.user.id);
      const scopes = await harness.db
        .select({ id: s.idempotencyKeys.scopeId })
        .from(s.idempotencyKeys)
        .where(
          and(
            eq(s.idempotencyKeys.scopeType, 'USER'),
            eq(s.idempotencyKeys.key, key),
          ),
        );
      expect(new Set(scopes.map((scope) => scope.id))).toEqual(
        new Set([fixture.staff.user.id, admin.user.id]),
      );
    },
  );
});
