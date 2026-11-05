import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import {
  issuedServiceClientSchema,
  serviceClientListSchema,
  serviceClientSchema,
} from '../src/users/service-clients.schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/** -44 외부 시스템 토큰 관리 API (docs/api.md 8장, ERD 7장 service_clients). 실제 인증·일회용 DB */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
const code = (body: unknown) => (body as ErrorBody).error.code;

describeIfDb('외부 시스템 토큰 발급·목록·폐기 API (e2e)', () => {
  let context: OrderAuthHarness;
  let admin: OrderLogin;
  const http = () => request(context.app.getHttpServer());
  const issue = (body: object, authorization = admin.authorization) =>
    http()
      .post('/api/v1/admin/service-clients')
      .set('Authorization', authorization)
      .send(body);
  const list = (authorization = admin.authorization) =>
    http()
      .get('/api/v1/admin/service-clients')
      .set('Authorization', authorization);
  const revoke = (clientId: string, authorization = admin.authorization) =>
    http()
      .post(`/api/v1/admin/service-clients/${clientId}/revoke`)
      .set('Authorization', authorization);
  // 지금 범위를 요구하는 API는 GPU 워커 내부 API뿐이다 (빈 대기열이면 204)
  const claim = (token: string) =>
    http()
      .post('/api/v1/internal/gpu/jobs/claim')
      .set('Authorization', 'Bearer ' + token)
      .send({ workerId: 'service-client-test' });

  beforeAll(async () => {
    context = await createOrderAuthHarness();
    admin = await registerAndLogin(context, 'ADMIN');
  }, 30_000);
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('발급: 토큰은 이 응답에서 한 번만(no-store), DB에는 해시만, 허용 범위만 통과', async () => {
    const res = await issue({ name: ' MES ', scopes: ['GPU_WORKER'] }).expect(
      201,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const issued = issuedServiceClientSchema.parse(res.body);
    expect(issued).toMatchObject({
      name: 'MES',
      scopes: ['GPU_WORKER'],
      revokedAt: null,
    });
    expect(issued.token).toMatch(/^svc_[A-Za-z0-9_-]{43}$/);
    const [row] = await context.db
      .select()
      .from(s.serviceClients)
      .where(eq(s.serviceClients.publicId, issued.clientId));
    expect(row!.tokenHash).toBe(
      createHash('sha256').update(issued.token).digest('hex'),
    );
    expect(JSON.stringify(row).includes(issued.token)).toBe(false);
    await claim(issued.token).expect(204);
    const other = issuedServiceClientSchema.parse(
      (await issue({ name: 'MES', scopes: ['PRODUCTION_READ'] }).expect(201))
        .body,
    );
    // 같은 이름도 되고 토큰은 따로다
    expect(other.clientId).not.toBe(issued.clientId);
    expect(code((await claim(other.token).expect(403)).body)).toBe('FORBIDDEN');
  });

  it('목록: 폐기한 것까지 만든 순서로, 토큰·해시 없이', async () => {
    const first = issuedServiceClientSchema.parse(
      (await issue({ name: '첫째', scopes: ['PRODUCTION_READ'] }).expect(201))
        .body,
    );
    const second = issuedServiceClientSchema.parse(
      (
        await issue({
          name: '둘째',
          scopes: ['PRODUCTION_EVENT_WRITE', 'SHIPMENT_WRITE'],
        }).expect(201)
      ).body,
    );
    await revoke(first.clientId).expect(200);
    const res = await list().expect(200);
    const { items } = serviceClientListSchema.parse(res.body);
    const ids = items.map((item) => item.clientId);
    expect(ids.indexOf(first.clientId)).toBeLessThan(
      ids.indexOf(second.clientId),
    );
    const revoked = items.find((item) => item.clientId === first.clientId);
    expect(revoked).toMatchObject({
      name: '첫째',
      scopes: ['PRODUCTION_READ'],
    });
    expect(revoked?.revokedAt).toMatch(/Z$/);
    const body = JSON.stringify(res.body);
    expect(body.includes(first.token) || body.includes(second.token)).toBe(
      false,
    );
    expect(body.includes('tokenHash')).toBe(false);
  });

  it('폐기: 그 토큰은 바로 401, 다시 폐기해도 처음 시각 그대로, 없는 ID·토큰을 넣으면 404', async () => {
    const issued = issuedServiceClientSchema.parse(
      (await issue({ name: 'GPU', scopes: ['GPU_WORKER'] }).expect(201)).body,
    );
    await claim(issued.token).expect(204);
    const once = serviceClientSchema.parse(
      (await revoke(issued.clientId).expect(200)).body,
    );
    expect(once.revokedAt).not.toBeNull();
    expect(code((await claim(issued.token).expect(401)).body)).toBe(
      'UNAUTHORIZED',
    );
    const twice = serviceClientSchema.parse(
      (await revoke(issued.clientId).expect(200)).body,
    );
    expect(twice).toEqual(once);
    expect(code((await revoke('svc_unknown123').expect(404)).body)).toBe(
      'NOT_FOUND',
    );
    await revoke(issued.token).expect(404);
  });

  it('관리자만: 토큰 없음·무효·서비스 토큰 401, 고객·운영자 403', async () => {
    const issued = issuedServiceClientSchema.parse(
      (await issue({ name: '권한', scopes: ['GPU_WORKER'] }).expect(201)).body,
    );
    expect(
      code(
        (await http().get('/api/v1/admin/service-clients').expect(401)).body,
      ),
    ).toBe('LOGIN_REQUIRED');
    expect(code((await list('Bearer invalid').expect(401)).body)).toBe(
      'UNAUTHORIZED',
    );
    await list('Bearer ' + issued.token).expect(401);
    for (const role of ['CUSTOMER', 'OPERATOR'] as const) {
      const user = await registerAndLogin(context, role);
      await list(user.authorization).expect(403);
      await issue(
        { name: 'x', scopes: ['GPU_WORKER'] },
        user.authorization,
      ).expect(403);
      await revoke(issued.clientId, user.authorization).expect(403);
    }
    // 권한 없는 폐기 시도는 아무것도 바꾸지 않는다
    await claim(issued.token).expect(204);
  });

  it('발급 본문 검증: 이름 비어 있음·공백만·100자 초과·제어 문자, 범위 빔·모름·중복, 모르는 필드는 400', async () => {
    const before = await context.db.$count(s.serviceClients);
    for (const body of [
      { scopes: ['GPU_WORKER'] },
      { name: '   ', scopes: ['GPU_WORKER'] },
      { name: 'a'.repeat(101), scopes: ['GPU_WORKER'] },
      { name: 'a\tb', scopes: ['GPU_WORKER'] },
      { name: 'a\nb', scopes: ['GPU_WORKER'] },
      { name: 'MES', scopes: [] },
      { name: 'MES', scopes: ['NOPE'] },
      { name: 'MES', scopes: ['GPU_WORKER', 'GPU_WORKER'] },
      { name: 'MES', scopes: ['GPU_WORKER'], token: 'svc_x' },
    ]) {
      expect(code((await issue(body).expect(400)).body)).toBe(
        'VALIDATION_FAILED',
      );
    }
    expect(await context.db.$count(s.serviceClients)).toBe(before);
    // 앞뒤 공백을 뺀 100자는 된다
    await issue({
      name: ` ${'a'.repeat(100)} `,
      scopes: ['GPU_WORKER'],
    }).expect(201);
  });
});
