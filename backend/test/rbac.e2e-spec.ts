import { createHash, randomBytes } from 'node:crypto';
import { Controller, Get, INestApplication, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request, { type Response } from 'supertest';
import { App } from 'supertest/types';
import { AuthModule } from '../src/auth/auth.module';
import {
  AuthGuard,
  RequireRoles,
  RequireScopes,
  RolesGuard,
  ServiceScopeGuard,
} from '../src/auth/auth.guard';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';

/**
 * 역할별 접근 제어(F4-04)와 외부 시스템 서비스 토큰을 실제 DB로 확인한다.
 * 가드를 시험할 전용 경로를 테스트 안에서만 만든다.
 */
@Controller('rbac-probe')
class ProbeController {
  @Get('any')
  @UseGuards(AuthGuard)
  any() {
    return { ok: true };
  }

  @Get('staff')
  @RequireRoles('OPERATOR', 'ADMIN')
  staff() {
    return { ok: true };
  }

  @Get('admin')
  @RequireRoles('ADMIN')
  admin() {
    return { ok: true };
  }

  @Get('mes-read')
  @RequireScopes('PRODUCTION_READ')
  mesRead() {
    return { ok: true };
  }

  @Get('roles-missing')
  @UseGuards(AuthGuard, RolesGuard) // RequireRoles를 빠뜨린 실수
  rolesMissing() {
    return { ok: true };
  }

  @Get('mes-unscoped')
  @UseGuards(ServiceScopeGuard) // 범위를 빠뜨린 실수
  mesUnscoped() {
    return { ok: true };
  }

  @Get('mes-ship')
  @RequireScopes('SHIPMENT_WRITE')
  mesShip() {
    return { ok: true };
  }
}

const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;

describeIfDb('역할별 접근 제어 (e2e)', () => {
  let app: INestApplication<App>;
  let pool: Pool;
  const run = randomBytes(4).toString('hex');
  const serviceToken = `svc_${randomBytes(24).toString('base64url')}`;
  const password = randomBytes(12).toString('base64url'); // 실행마다 새로 만듦
  let customerToken = '';
  let operatorToken = '';

  const get = (path: string, token?: string) => {
    const req = request(app.getHttpServer()).get(`/api/v1/rbac-probe/${path}`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  const signup = async (name: string) => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({
        email: `${name}-${run}@e2e.test`,
        password,
        name: '테스트',
        phone: '010-1234-5678',
        agreements: { termsOfService: true, privacyPolicy: true },
      })
      .expect(201);
    return (res.body as { accessToken: string }).accessToken;
  };

  beforeAll(async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule, AuthModule],
      controllers: [ProbeController],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(
      "DELETE FROM rate_limit_counters WHERE counter_key LIKE 'SIGNUP:%'",
    );

    customerToken = await signup('customer');
    operatorToken = await signup('operator');
    // 역할은 DB에서 읽으므로 같은 토큰으로 운영자 권한을 시험할 수 있다
    await pool.query("UPDATE users SET role = 'OPERATOR' WHERE email = $1", [
      `operator-${run}@e2e.test`,
    ]);
    await pool.query(
      `INSERT INTO service_clients (id, public_id, name, token_hash, scopes)
       VALUES (gen_random_uuid(), $1, 'e2e MES', $2, '{PRODUCTION_READ,PRODUCTION_EVENT_WRITE}')`,
      [
        `svc_e2e_${run}`,
        createHash('sha256').update(serviceToken).digest('hex'),
      ],
    );
  });

  afterAll(async () => {
    const mine = "(SELECT id FROM users WHERE email LIKE '%@e2e.test')";
    await pool.query(`DELETE FROM refresh_tokens WHERE user_id IN ${mine}`);
    await pool.query(`DELETE FROM refresh_families WHERE user_id IN ${mine}`);
    await pool.query(`DELETE FROM user_consents WHERE user_id IN ${mine}`);
    await pool.query("DELETE FROM users WHERE email LIKE '%@e2e.test'");
    await pool.query('DELETE FROM service_clients WHERE public_id = $1', [
      `svc_e2e_${run}`,
    ]);
    await pool.end();
    await app.close();
  });

  it('로그인만 필요한 경로: 토큰 없으면 401 LOGIN_REQUIRED, 고객도 통과', async () => {
    expect(code(await get('any').expect(401))).toBe('LOGIN_REQUIRED');
    await get('any', customerToken).expect(200);
  });

  it('역할 경로: 허용 역할이 아니면 403 FORBIDDEN', async () => {
    expect(code(await get('staff', customerToken).expect(403))).toBe(
      'FORBIDDEN',
    );
    await get('staff', operatorToken).expect(200);
    expect(code(await get('admin', operatorToken).expect(403))).toBe(
      'FORBIDDEN',
    );
    expect(code(await get('staff').expect(401))).toBe('LOGIN_REQUIRED');
    // 역할을 정하지 않은 경로는 누구도 통과하지 못함
    expect(code(await get('roles-missing', operatorToken).expect(403))).toBe(
      'FORBIDDEN',
    );
  });

  it('강등되면 다음 요청부터 바로 403 (역할을 토큰이 아니라 DB에서 읽음)', async () => {
    const token = await signup('demoted');
    await pool.query("UPDATE users SET role = 'ADMIN' WHERE email = $1", [
      `demoted-${run}@e2e.test`,
    ]);
    await get('admin', token).expect(200);
    await pool.query("UPDATE users SET role = 'OPERATOR' WHERE email = $1", [
      `demoted-${run}@e2e.test`,
    ]);
    expect(code(await get('admin', token).expect(403))).toBe('FORBIDDEN');
  });

  it('이미 받은 토큰도 계정이 비활성·탈퇴되면 다음 요청부터 401', async () => {
    for (const change of ["status = 'DISABLED'", 'deleted_at = now()']) {
      const name = `gone${change.length}`;
      const token = await signup(name);
      await get('any', token).expect(200);
      await pool.query(`UPDATE users SET ${change} WHERE email = $1`, [
        `${name}-${run}@e2e.test`,
      ]);
      expect(code(await get('any', token).expect(401))).toBe('UNAUTHORIZED');
    }
  });

  it('서비스 토큰: 허용 범위 안이면 통과, 밖이면 403, 사용자 토큰·모르는 토큰은 401', async () => {
    await get('mes-read', serviceToken).expect(200);
    expect(code(await get('mes-unscoped', serviceToken).expect(403))).toBe(
      'FORBIDDEN',
    ); // 범위를 정하지 않은 경로는 열리지 않음
    expect(code(await get('mes-ship', serviceToken).expect(403))).toBe(
      'FORBIDDEN',
    );
    expect(code(await get('mes-read', operatorToken).expect(401))).toBe(
      'UNAUTHORIZED',
    );
    // 서비스 토큰은 사용자 경로에 쓸 수 없음
    expect(code(await get('any', serviceToken).expect(401))).toBe(
      'UNAUTHORIZED',
    );
    expect(code(await get('staff', serviceToken).expect(401))).toBe(
      'UNAUTHORIZED',
    );
    expect(code(await get('mes-read', 'svc_unknown').expect(401))).toBe(
      'UNAUTHORIZED',
    );
    expect(code(await get('mes-read').expect(401))).toBe('UNAUTHORIZED');
  });

  it('폐기된 서비스 토큰은 401', async () => {
    await pool.query(
      'UPDATE service_clients SET revoked_at = now() WHERE public_id = $1',
      [`svc_e2e_${run}`],
    );
    expect(code(await get('mes-read', serviceToken).expect(401))).toBe(
      'UNAUTHORIZED',
    );
  });

  it('주문 상태 변경 API가 실제 로그인으로 요청자를 확인한다', async () => {
    const path = '/api/v1/orders/ORD-000000-0000/status-events';
    const anonymous = await request(app.getHttpServer())
      .post(path)
      .send({ toStatus: 'REVIEWING' })
      .expect(401);
    expect(code(anonymous)).toBe('LOGIN_REQUIRED');
    // 운영자 토큰은 인증을 통과해 그다음 판단(멱등성 키·주문 조회 등)으로 넘어간다
    const operator = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ toStatus: 'REVIEWING' });
    expect([operator.status, code(operator)]).toEqual([404, 'NOT_FOUND']);
    // 고객은 인증은 되지만 주문 상태를 바꿀 권한이 없음
    const customer = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ toStatus: 'REVIEWING' });
    expect([customer.status, code(customer)]).toEqual([403, 'FORBIDDEN']);
  });
});
