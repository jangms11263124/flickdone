import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { z } from 'zod';
import { sha256Hex } from '../../src/auth/auth-crypto';
import { sessionResponseSchema } from '../../src/auth/auth.controller';
import type { Role } from '../../src/auth/auth.guard';
import { CSRF_HEADER } from '../../src/auth/csrf.guard';
import { configureHttp } from '../../src/common/openapi';
import { uuidv7 } from '../../src/common/uuid';
import * as s from '../../src/db/schema';
import { PG_POOL } from '../../src/db/drizzle.module';
import { orderCreatedResponseSchema } from '../../src/orders/order-creation.schema';
import { createLocalTestDatabase } from './local-test-database';
import { createOrderFixture } from './order-creation.fixture';

/** 가입에 필수인 약관 동의 (docs/api.md 2장) */
export const AGREEMENTS = { termsOfService: true, privacyPolicy: true };
/** 가입 필수 항목 이름 · 연락처 (2차 QA 24) */
export const SIGNUP_PROFILE = { name: '테스트 고객', phone: '010-1234-5678' };

export type OrderTarget = 'REVIEWING' | 'QUEUED';
export type OrderAuthHarness = Awaited<
  ReturnType<typeof createOrderAuthHarness>
>;
export type OrderLogin = Awaited<ReturnType<typeof registerAndLogin>>;
export type AuthenticatedOrder = Awaited<ReturnType<typeof authenticatedOrder>>;

/**
 * 환경변수만 일회용 DB로 바꾼다. 인증·DB provider와 앱 구성을 대체하지 않는다.
 * `configure`로 외부 연동 provider(저장소 등)만 가짜로 바꿀 수 있다.
 */
export async function createOrderAuthHarness(
  configure: (builder: TestingModuleBuilder) => TestingModuleBuilder = (
    builder,
  ) => builder,
) {
  const previousUrl = process.env.DATABASE_URL;
  const database = await createLocalTestDatabase();
  let app: INestApplication<App> | undefined;
  const close = async () => {
    try {
      await app?.close();
    } finally {
      try {
        await database.dispose();
      } finally {
        if (previousUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previousUrl;
      }
    }
  };
  try {
    const result = await database.pool.query<{ name: string }>(
      'SELECT current_database() AS name',
    );
    const name = result.rows[0]?.name;
    if (!previousUrl || !name) throw new Error('인증 연동 테스트 DB 준비 실패');
    const url = new URL(previousUrl);
    url.pathname = `/${name}`;
    process.env.DATABASE_URL = url.toString();
    // AppModule의 ConfigModule이 일회용 DB 주소를 읽은 뒤 구성되게 지연 로드한다.
    const { AppModule } = jest.requireActual<
      typeof import('../../src/app.module.js')
    >('../../src/app.module.js');
    const module = await configure(
      Test.createTestingModule({ imports: [AppModule] }),
    ).compile();
    app = module.createNestApplication<INestApplication<App>>();
    configureHttp(app);
    await app.init();
    const connected = await app
      .get<Pool>(PG_POOL)
      .query<{ name: string }>('SELECT current_database() AS name');
    if (connected.rows[0]?.name !== name)
      throw new Error('실제 앱이 일회용 DB에 연결되지 않았습니다.');
    return { app, db: database.db, jwt: app.get(JwtService), close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** 역할만 테스트 DB에서 준비하고, 실제 로그인 응답의 JWT를 사용한다. */
export async function registerAndLogin(
  harness: OrderAuthHarness,
  role: Role = 'CUSTOMER',
) {
  const email = `order-auth-${randomUUID()}@example.invalid`;
  const password = randomBytes(18).toString('base64url');
  await request(harness.app.getHttpServer())
    .post('/api/v1/auth/signup')
    .set(CSRF_HEADER, 'XMLHttpRequest')
    .send({ email, password, ...SIGNUP_PROFILE, agreements: AGREEMENTS })
    .expect(201);
  const [user] = await harness.db
    .update(s.users)
    .set({ role })
    .where(eq(s.users.email, email))
    .returning();
  if (!user) throw new Error('인증 연동 테스트 계정 준비 실패');
  const response = await request(harness.app.getHttpServer())
    .post('/api/v1/auth/login')
    .set(CSRF_HEADER, 'XMLHttpRequest')
    .send({ email, password })
    .expect(200);
  const session = sessionResponseSchema.parse(response.body);
  const cookies = z
    .object({ 'set-cookie': z.array(z.string()) })
    .parse(response.headers)['set-cookie'];
  // 고객은 refresh_token, 운영자 · 관리자는 refresh_token_staff (한 브라우저에서 두 로그인을 따로 유지)
  const audience = role === 'CUSTOMER' ? 'customer' : 'backoffice';
  const cookieName =
    audience === 'customer' ? 'refresh_token' : 'refresh_token_staff';
  const refreshCookie = cookies
    .find((cookie) => cookie.startsWith(`${cookieName}=`))
    ?.split(';')[0];
  if (!refreshCookie) throw new Error('로그인 refresh 쿠키 누락');
  return {
    user,
    password,
    session,
    refreshCookie,
    /** refresh · logout에 X-Auth-Audience로 실을 로그인 쪽 */
    audience,
    authorization: `Bearer ${session.accessToken}`,
  };
}

/** MES 서비스 토큰. 발급 API 대신 행을 직접 만든다 */
export async function createServiceClient(
  harness: OrderAuthHarness,
  scopes: (typeof s.serviceClients.$inferInsert)['scopes'] = [
    'PRODUCTION_READ',
  ],
) {
  const token = `svc_${randomBytes(24).toString('base64url')}`;
  const [client] = await harness.db
    .insert(s.serviceClients)
    .values({
      id: uuidv7(),
      publicId: `svc_${randomUUID().slice(0, 12)}`,
      name: 'e2e-test',
      tokenHash: sha256Hex(token),
      scopes,
    })
    .returning();
  if (!client) throw new Error('MES 테스트 토큰 준비 실패');
  return { client, authorization: `Bearer ${token}` };
}

export function transition(
  harness: OrderAuthHarness,
  fixture: AuthenticatedOrder,
  authorization: string | undefined,
  key?: string,
) {
  const pending = request(harness.app.getHttpServer())
    .post(`/api/v1/orders/${fixture.orderNo}/status-events`)
    .send({ toStatus: fixture.target });
  if (authorization !== undefined) pending.set('Authorization', authorization);
  if (key !== undefined) pending.set('Idempotency-Key', key);
  return pending;
}

export async function markPaid(harness: OrderAuthHarness, orderId: string) {
  // 결제 API 구현 대신 이 주문의 결제 확인 데이터만 준비한다.
  await harness.db
    .update(s.orders)
    .set({ paymentStatus: 'PAID' })
    .where(eq(s.orders.id, orderId));
}

export async function authenticatedOrder(
  harness: OrderAuthHarness,
  target: OrderTarget,
  role: 'OPERATOR' | 'ADMIN' = 'OPERATOR',
) {
  const customer = await registerAndLogin(harness);
  const staff = await registerAndLogin(harness, role);
  const quote = await createOrderFixture(harness.db, { owner: customer.user });
  const response = await request(harness.app.getHttpServer())
    .post('/api/v1/orders')
    .set('Authorization', customer.authorization)
    .set('Idempotency-Key', randomUUID())
    .send(quote.command)
    .expect(201);
  const created = orderCreatedResponseSchema.parse(response.body);
  const [order] = await harness.db
    .select({ id: s.orders.id })
    .from(s.orders)
    .where(eq(s.orders.orderNo, created.orderNo));
  if (!order) throw new Error('인증 연동 테스트 주문 생성 실패');
  const fixture = {
    customer,
    staff,
    target,
    orderNo: created.orderNo,
    orderId: order.id,
  };
  if (target === 'QUEUED') {
    await transition(
      harness,
      { ...fixture, target: 'REVIEWING' },
      staff.authorization,
      randomUUID(),
    ).expect(201);
    await markPaid(harness, order.id);
  }
  return fixture;
}

export async function orderAuthState(
  harness: OrderAuthHarness,
  fixture: AuthenticatedOrder,
) {
  const [order] = await harness.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.id, fixture.orderId));
  const events = await harness.db
    .select()
    .from(s.orderStatusEvents)
    .where(eq(s.orderStatusEvents.orderId, fixture.orderId))
    .orderBy(s.orderStatusEvents.seq);
  const keys = await harness.db
    .select({
      scopeId: s.idempotencyKeys.scopeId,
      key: s.idempotencyKeys.key,
      status: s.idempotencyKeys.status,
      responseStatus: s.idempotencyKeys.responseStatus,
    })
    .from(s.idempotencyKeys)
    .where(
      and(
        eq(s.idempotencyKeys.scopeType, 'USER'),
        eq(s.idempotencyKeys.scopeId, fixture.staff.user.id),
      ),
    )
    .orderBy(s.idempotencyKeys.key);
  return { order, events, keys };
}
