import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request, { type Response } from 'supertest';
import { App } from 'supertest/types';
import { AuthKeys } from '../src/auth/auth-crypto';
import { CONSENT_VERSIONS } from '../src/auth/auth.constants';
import {
  meResponseSchema,
  refreshResponseSchema,
  sessionResponseSchema,
} from '../src/auth/auth.controller';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';

/**
 * 가입·로그인·토큰 갱신·로그아웃·내 정보 (docs/api.md 2장, docs/erd.md 5장)를 실제 DB로 확인한다.
 * 테스트 계정은 `@e2e.test` 이메일로 만들고 끝에 지운다.
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

type SessionBody = {
  accessToken: string;
  expiresIn: number;
  user: { publicId: string; email: string; role: string };
};

/** Set-Cookie에서 이름이 맞는 쿠키 값 (Secure 쿠키라 supertest가 자동으로 보내지 않음) */
function cookieValue(res: Response, name: string): string | undefined {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const line = header?.find((c) => c.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(';')[0];
}
function setCookieNames(res: Response): string[] {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  return (header ?? []).map((c) => c.split('=')[0] ?? '');
}
const code = (res: Response) => (res.body as ErrorBody).error.code;

describeIfDb('인증 API (e2e)', () => {
  let app: INestApplication<App>;
  let pool: Pool;
  const run = randomBytes(4).toString('hex');
  const email = (n: string) => `${n}-${run}@e2e.test`;
  const password = randomBytes(12).toString('base64url'); // 실행마다 새로 만듦 (고정 비밀번호를 코드에 두지 않음)

  const agreements = { termsOfService: true, privacyPolicy: true };
  // 가입 필수 항목 (2차 QA 24)
  const profile = { name: '테스트', phone: '010-1234-5678' };
  // 가입·로그인·refresh·logout은 CSRF 헤더가 필요 (docs/api.md 0장 인증)
  const signup = (address: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email: address, password, ...profile, agreements });
  const login = (address: string, pw = password, cookie?: string) => {
    const req = request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email: address, password: pw });
    return cookie ? req.set('Cookie', cookie) : req;
  };
  const refresh = (token: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .set('Cookie', `refresh_token=${token}`);
  const logout = () =>
    request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set(CSRF_HEADER, 'XMLHttpRequest');

  beforeAll(async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    // 같은 IP(로컬)로 여러 번 돌려도 가입·로그인 제한에 걸리지 않게
    await pool.query(
      "DELETE FROM rate_limit_counters WHERE counter_key LIKE 'SIGNUP:%'",
    );
    await pool.query('DELETE FROM login_attempts');
  });

  // 가입 제한(IP당 1시간 10회)은 테스트마다 다시 센다 (모든 요청이 같은 로컬 IP)
  beforeEach(async () => {
    await pool.query(
      "DELETE FROM rate_limit_counters WHERE counter_key LIKE 'SIGNUP:%'",
    );
  });

  afterAll(async () => {
    const mine = "(SELECT id FROM users WHERE email LIKE '%@e2e.test')";
    await pool.query(`DELETE FROM refresh_tokens WHERE user_id IN ${mine}`);
    await pool.query(`DELETE FROM refresh_families WHERE user_id IN ${mine}`);
    await pool.query(`DELETE FROM user_consents WHERE user_id IN ${mine}`);
    await pool.query("DELETE FROM users WHERE email LIKE '%@e2e.test'");
    await pool.query('DELETE FROM login_attempts');
    await pool.end();
    await app.close();
  });

  it('약관 동의가 없거나 false면 400, 동의하면 종류별 버전·시각이 남는다 (S15P31D110-205)', async () => {
    const send = (body: object) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/signup')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ email: email('consent'), password, ...profile, ...body });
    const fields = (res: Response) =>
      (res.body as ErrorBody).error.details?.fields;
    const missing = await send({}).expect(400);
    expect(code(missing)).toBe('VALIDATION_FAILED');
    expect(fields(missing)).toEqual([
      expect.objectContaining({ path: 'agreements' }),
    ]);
    const declined = await send({
      agreements: { termsOfService: true, privacyPolicy: false },
    }).expect(400);
    expect(fields(declined)).toEqual([
      expect.objectContaining({ path: 'agreements.privacyPolicy' }),
    ]);
    const { rowCount } = await pool.query(
      'SELECT 1 FROM users WHERE email = $1',
      [email('consent')],
    );
    expect(rowCount).toBe(0); // 거부된 가입은 회원 행도 없다

    await send({ agreements }).expect(201);
    const { rows } = await pool.query<{
      kind: string;
      version: string;
      agreed_at: Date;
    }>(
      `SELECT c.kind, c.version, c.agreed_at FROM user_consents c
         JOIN users u ON u.id = c.user_id WHERE u.email = $1 ORDER BY c.kind`,
      [email('consent')],
    );
    // enum 정렬 = 선언 순서
    expect(rows.map((r) => [r.kind, r.version])).toEqual([
      ['TERMS_OF_SERVICE', CONSENT_VERSIONS.TERMS_OF_SERVICE],
      ['PRIVACY_POLICY', CONSENT_VERSIONS.PRIVACY_POLICY],
    ]);
    for (const r of rows)
      expect(Date.now() - r.agreed_at.getTime()).toBeLessThan(60_000);
  });

  it('가입하면 바로 로그인 상태: accessToken + refresh·신뢰 기기 쿠키, 역할은 CUSTOMER', async () => {
    const res = await signup(`  ${email('Signup').toUpperCase()} `).expect(201);
    sessionResponseSchema.parse(res.body); // 문서(OpenAPI)에 적은 응답 형식과 같은지
    const body = res.body as SessionBody;
    expect(body.expiresIn).toBe(900);
    expect(body.user.email).toBe(email('signup')); // 정규화
    expect(body.user.role).toBe('CUSTOMER');
    expect(body.user.publicId).toMatch(/^usr_/);
    expect(cookieValue(res, 'refresh_token')).toBeTruthy();
    expect(
      setCookieNames(res).some((n) => n.startsWith('trusted_device_')),
    ).toBe(true);
    const refreshLine = (res.headers['set-cookie'] as unknown as string[]).find(
      (c) => c.startsWith('refresh_token='),
    );
    expect(refreshLine).toMatch(/HttpOnly/);
    expect(refreshLine).toMatch(/Secure/);
    expect(refreshLine).toMatch(/SameSite=Strict/);
    expect(refreshLine).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('이미 가입된 이메일은 대소문자가 달라도 409, 형식 오류는 400', async () => {
    await signup(email('dup')).expect(201);
    const dup = await signup(email('DUP')).expect(409);
    expect(code(dup)).toBe('EMAIL_ALREADY_EXISTS');
    const bad = await request(app.getHttpServer())
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email: 'not-an-email', password: 'short' })
      .expect(400);
    expect(code(bad)).toBe('VALIDATION_FAILED');
  });

  it('이름 · 연락처가 없거나 연락처 형식이 틀리면 400이고 가입하지 않는다 (2차 QA 24)', async () => {
    const paths = (res: Response) =>
      (
        (res.body as ErrorBody).error.details?.fields as
          { path: string }[] | undefined
      )?.map(({ path }) => path);
    const send = (body: object) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/signup')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ email: email('profile'), password, agreements, ...body });
    expect(paths(await send({}).expect(400))).toEqual(['name', 'phone']);
    expect(
      paths(await send({ name: ' ', phone: '010-1234-5678' }).expect(400)),
    ).toEqual(['name']);
    for (const phone of ['010', '01-123-4567', '010-1234-5678-9']) {
      expect(paths(await send({ name: '테스트', phone }).expect(400))).toEqual([
        'phone',
      ]);
    }
    await send(profile).expect(201);
  });

  it('예전 화면이 회사명을 보내도 가입되고, /me에는 회사명이 없다 (S15P31D110-207)', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({
        email: email('company'),
        password,
        ...profile,
        agreements,
        companyName: '테스트 회사',
      })
      .expect(201);
    const me = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${(res.body as SessionBody).accessToken}`)
      .expect(200);
    expect(me.body).not.toHaveProperty('companyName');
    meResponseSchema.parse(me.body);
  });

  it('가입은 IP당 1시간 10회, 넘으면 429 RATE_LIMIT', async () => {
    for (let i = 0; i < 10; i++) await signup(email(`limit${i}`)).expect(201);
    const res = await signup(email('limit10')).expect(429);
    expect((res.body as ErrorBody).error.details).toEqual({
      reason: 'RATE_LIMIT',
    });
  });

  it('로그인 실패는 계정이 있든 없든 같은 401, 성공하면 /me 조회', async () => {
    await signup(email('login')).expect(201);
    const wrong = await login(email('login'), 'wrong-password').expect(401);
    const missing = await login(email('nobody')).expect(401);
    expect(code(wrong)).toBe('INVALID_CREDENTIALS');
    expect(missing.body).toEqual(wrong.body);

    const ok = await login(email('login')).expect(200);
    sessionResponseSchema.parse(ok.body);
    const me = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${(ok.body as SessionBody).accessToken}`)
      .expect(200);
    expect(me.body).toMatchObject({
      email: email('login'),
      role: 'CUSTOMER',
      name: '테스트',
    });
    expect(me.body).not.toHaveProperty('id');
    meResponseSchema.parse(me.body); // strict: 문서에 없는 필드가 새지 않음
  });

  it('로그인 유지: rememberMe면 refresh 쿠키 Max-Age 14일·서버 14일, 아니면 세션 쿠키·서버 1일, 갱신해도 같은 종류 (S15P31D110-288)', async () => {
    await signup(email('remember')).expect(201);
    const refreshLine = (res: Response) =>
      (res.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('refresh_token='),
      )!;
    const expiry = async (token: string) => {
      const { rows } = await pool.query<{ days: number; at: string }>(
        `SELECT round(extract(epoch FROM (expires_at - now())) / 86400)::int AS days, expires_at::text AS at
           FROM refresh_tokens WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`,
        [token],
      );
      return rows[0]!;
    };
    const expiresDays = async (token: string) => (await expiry(token)).days;

    const kept = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email: email('remember'), password, rememberMe: true })
      .expect(200);
    expect(refreshLine(kept)).toMatch(/Max-Age=1209600/);
    expect(await expiresDays(cookieValue(kept, 'refresh_token')!)).toBe(14);

    const session = await login(email('remember')).expect(200); // rememberMe 생략 = false
    expect(refreshLine(session)).not.toMatch(/Max-Age|Expires/);
    expect(await expiresDays(cookieValue(session, 'refresh_token')!)).toBe(1);

    // 갱신은 로그인 때 고른 종류를 따른다
    const keptAgain = await refresh(cookieValue(kept, 'refresh_token')!).expect(
      200,
    );
    expect(refreshLine(keptAgain)).toMatch(/Max-Age=1209600/);
    const sessionAgain = await refresh(
      cookieValue(session, 'refresh_token')!,
    ).expect(200);
    expect(refreshLine(sessionAgain)).not.toMatch(/Max-Age|Expires/);
    // 유지 안 함은 로그인 + 1일 고정: 갱신해도 만료가 늘지 않는다
    expect((await expiry(cookieValue(sessionAgain, 'refresh_token')!)).at).toBe(
      (await expiry(cookieValue(session, 'refresh_token')!)).at,
    );
  });

  it('/me: 토큰 없으면 LOGIN_REQUIRED, 깨진 토큰·tokenVersion 불일치는 UNAUTHORIZED', async () => {
    const me = () => request(app.getHttpServer()).get('/api/v1/me');
    expect(code(await me().expect(401))).toBe('LOGIN_REQUIRED');
    expect(
      code(await me().set('Authorization', 'Bearer abc').expect(401)),
    ).toBe('UNAUTHORIZED');

    const res = await signup(email('tv')).expect(201);
    await pool.query(
      'UPDATE users SET token_version = token_version + 1 WHERE email = $1',
      [email('tv')],
    );
    const after = await me()
      .set('Authorization', `Bearer ${(res.body as SessionBody).accessToken}`)
      .expect(401);
    expect(code(after)).toBe('UNAUTHORIZED');
    // 발급 시점 tokenVersion이 다른 refresh 토큰도 거부되고 묶음이 폐기됨
    expect(
      code(await refresh(cookieValue(res, 'refresh_token')!).expect(401)),
    ).toBe('UNAUTHORIZED');
  });

  it('refresh 교체: 새 토큰 발급, 쓴 토큰은 30초 안 1번만 ROTATED, 그다음은 묶음 전체 폐기', async () => {
    const first = cookieValue(
      await signup(email('rotate')).expect(201),
      'refresh_token',
    )!;
    const rotated = await refresh(first).expect(200);
    refreshResponseSchema.parse(rotated.body);
    const second = cookieValue(rotated, 'refresh_token')!;
    expect(second).not.toBe(first);
    expect((rotated.body as { accessToken: string }).accessToken).toBeTruthy();

    expect(code(await refresh(first).expect(401))).toBe(
      'REFRESH_TOKEN_ROTATED',
    ); // 다른 탭
    expect(code(await refresh(first).expect(401))).toBe('UNAUTHORIZED'); // 유예는 1번 → 탈취로 봄
    expect(code(await refresh(second).expect(401))).toBe('UNAUTHORIZED'); // 같은 묶음이 끊김
  });

  it('같은 refresh 토큰으로 동시에 갱신하면 하나만 새 토큰을 받는다', async () => {
    const token = cookieValue(
      await signup(email('race')).expect(201),
      'refresh_token',
    )!;
    // 묶음 행을 잡아 세 요청이 실제로 겹치게 만든다
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query(
      'SELECT 1 FROM refresh_families WHERE user_id = (SELECT id FROM users WHERE email = $1) FOR UPDATE',
      [email('race')],
    );
    const pending = Promise.all([
      refresh(token),
      refresh(token),
      refresh(token),
    ]);
    await new Promise((r) => setTimeout(r, 300));
    await holder.query('COMMIT');
    holder.release();
    const results = await pending;
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(
      results
        .filter((r) => r.status === 401)
        .map(code)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['REFRESH_TOKEN_ROTATED', 'UNAUTHORIZED']);
  });

  it('로그아웃하면 그 묶음의 토큰을 더 쓸 수 없고 쿠키를 지운다', async () => {
    const token = cookieValue(
      await signup(email('logout')).expect(201),
      'refresh_token',
    )!;
    const res = await logout()
      .set('Cookie', `refresh_token=${token}`)
      .expect(204);
    expect(cookieValue(res, 'refresh_token')).toBe('');
    expect(code(await refresh(token).expect(401))).toBe('UNAUTHORIZED');
    await logout().expect(204); // 쿠키 없어도 204
  });

  it('CSRF 헤더가 없거나 비면 가입·로그인·refresh·logout은 403 FORBIDDEN, 쿠키를 주지 않고 토큰도 그대로', async () => {
    const address = email('csrf');
    const token = cookieValue(
      await signup(address).expect(201),
      'refresh_token',
    )!;
    const cookie = `refresh_token=${token}`;
    for (const path of ['signup', 'login', 'refresh', 'logout']) {
      for (const header of [undefined, '']) {
        const req = request(app.getHttpServer())
          .post(`/api/v1/auth/${path}`)
          .set('Cookie', cookie);
        // 다른 사이트의 HTML 폼처럼 form-urlencoded로 보내도 막힌다 (login CSRF)
        const res = await (
          header === undefined ? req : req.set(CSRF_HEADER, header)
        )
          .type('form')
          .send({ email: address, password })
          .expect(403);
        expect(code(res)).toBe('FORBIDDEN');
        expect(setCookieNames(res)).toEqual([]);
      }
    }
    // 막힌 요청은 토큰을 교체·폐기하지 않았다
    await refresh(token).expect(200);
  });

  it('(이메일, IP) 단위 5번 실패 뒤에는 비밀번호를 확인하지 않고 429 LOGIN_THROTTLED', async () => {
    await signup(email('throttle')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    for (let i = 0; i < 5; i++)
      await login(email('throttle'), 'wrong').expect(401);
    const blocked = await login(email('throttle')).expect(429); // 맞는 비밀번호여도
    expect((blocked.body as ErrorBody).error.details).toEqual({
      reason: 'LOGIN_THROTTLED',
    });
  });

  it('거부 시간이 끝나면 다시 비밀번호를 확인해 로그인된다', async () => {
    await signup(email('unblock')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    for (let i = 0; i < 5; i++)
      await login(email('unblock'), 'wrong').expect(401);
    await login(email('unblock')).expect(429);
    await pool.query(
      "UPDATE login_attempts SET delay_until = now() - interval '1 second' WHERE delay_until IS NOT NULL",
    );
    await login(email('unblock')).expect(200);
  });

  it('로그인에 성공하면 IP·이메일 단위는 올린 1을 되돌린다', async () => {
    await signup(email('undo')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    await login(email('undo'), 'wrong').expect(401);
    const before = await pool.query<{
      subject_key: string;
      failed_count: number;
    }>(
      "SELECT subject_key, failed_count FROM login_attempts WHERE subject_key LIKE 'IP:%' OR subject_key LIKE 'EMAIL:%' ORDER BY subject_key",
    );
    await login(email('undo')).expect(200);
    const after = await pool.query<{
      subject_key: string;
      failed_count: number;
    }>(
      "SELECT subject_key, failed_count FROM login_attempts WHERE subject_key LIKE 'IP:%' OR subject_key LIKE 'EMAIL:%' ORDER BY subject_key",
    );
    expect(before.rows).toHaveLength(2);
    expect(after.rows).toEqual(before.rows);
  });

  it('ACTIVE가 아닌 계정은 비밀번호가 맞아도 같은 401', async () => {
    await signup(email('disabled')).expect(201);
    await pool.query("UPDATE users SET status = 'DISABLED' WHERE email = $1", [
      email('disabled'),
    ]);
    const res = await login(email('disabled')).expect(401);
    expect(code(res)).toBe('INVALID_CREDENTIALS');
  });

  it('30초 유예가 지난 재사용은 탈취로 보고 묶음 전체를 폐기한다', async () => {
    const first = cookieValue(
      await signup(email('late')).expect(201),
      'refresh_token',
    )!;
    const second = cookieValue(
      await refresh(first).expect(200),
      'refresh_token',
    )!;
    await pool.query(
      "UPDATE refresh_tokens SET used_at = now() - interval '31 seconds' WHERE used_at IS NOT NULL AND user_id = (SELECT id FROM users WHERE email = $1)",
      [email('late')],
    );
    expect(code(await refresh(first).expect(401))).toBe('UNAUTHORIZED');
    expect(code(await refresh(second).expect(401))).toBe('UNAUTHORIZED');
  });

  it('한도에 닿는 순간 동시에 온 시도는 하나만 비밀번호를 확인한다', async () => {
    await signup(email('edge')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    for (let i = 0; i < 4; i++) await login(email('edge'), 'wrong').expect(401);
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM login_attempts FOR UPDATE');
    const pending = Promise.all([
      login(email('edge'), 'wrong'),
      login(email('edge'), 'wrong'),
      login(email('edge'), 'wrong'),
    ]);
    await new Promise((r) => setTimeout(r, 300));
    await holder.query('COMMIT');
    holder.release();
    const statuses = (await pending).map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([401, 429, 429]);
  });

  it('거부 중에 누른 시도는 세지 않고, 거부가 끝난 뒤 또 틀리면 거부 시간이 두 배(60초)', async () => {
    await signup(email('double')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    for (let i = 0; i < 5; i++)
      await login(email('double'), 'wrong').expect(401);
    for (let i = 0; i < 3; i++)
      await login(email('double'), 'wrong').expect(429);
    const counted = await pool.query<{ failed_count: number }>(
      "SELECT failed_count FROM login_attempts WHERE subject_key LIKE 'EMAIL_IP:%'",
    );
    expect(counted.rows[0]?.failed_count).toBe(5);
    await pool.query(
      "UPDATE login_attempts SET delay_until = now() - interval '1 second' WHERE delay_until IS NOT NULL",
    );
    await login(email('double'), 'wrong').expect(401);
    const { rows } = await pool.query<{ seconds: number }>(
      "SELECT extract(epoch FROM delay_until - now())::float AS seconds FROM login_attempts WHERE subject_key LIKE 'EMAIL_IP:%'",
    );
    expect(rows[0]?.seconds).toBeGreaterThan(55);
    expect(rows[0]?.seconds).toBeLessThanOrEqual(60);
  });

  it('성공한 시도가 건 거부 시간은 되돌린다 (이메일 단위)', async () => {
    await signup(email('armed')).expect(201);
    await pool.query('DELETE FROM login_attempts');
    const emailKey = `EMAIL:${new AuthKeys(process.env.JWT_SECRET ?? '').subjectHash(email('armed'))}`;
    await pool.query(
      'INSERT INTO login_attempts (subject_key, failed_count, window_started_at) VALUES ($1, 9, now())',
      [emailKey],
    );
    await login(email('armed')).expect(200); // 10번째(한도)라 거부 시간을 걸었지만 성공
    const { rows } = await pool.query<{
      failed_count: number;
      delay_until: Date | null;
    }>(
      'SELECT failed_count, delay_until FROM login_attempts WHERE subject_key = $1',
      [emailKey],
    );
    expect(rows[0]).toEqual({ failed_count: 9, delay_until: null });
  });

  describe('고객 · 관리자 로그인을 쿠키로 나눈다', () => {
    /** 가입 뒤 역할을 바꾼 계정 */
    const staffAccount = async (name: string, role: 'OPERATOR' | 'ADMIN') => {
      await signup(email(name)).expect(201);
      await pool.query('UPDATE users SET role = $1 WHERE email = $2', [
        role,
        email(name),
      ]);
    };
    const loginAs = (address: string, audience: 'customer' | 'backoffice') =>
      login(address).set('X-Auth-Audience', audience);
    const refreshAs = (
      audience: 'customer' | 'backoffice',
      cookie: string | undefined,
    ) => {
      const req = request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .set('X-Auth-Audience', audience);
      return cookie ? req.set('Cookie', cookie) : req;
    };
    const logoutAs = (audience: 'customer' | 'backoffice', cookie: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .set('X-Auth-Audience', audience)
        .set('Cookie', cookie);

    it('운영자 · 관리자는 refresh_token_staff, 고객은 refresh_token을 받는다', async () => {
      await staffAccount('staff-cookie', 'ADMIN');
      const staff = await loginAs(email('staff-cookie'), 'backoffice').expect(
        200,
      );
      expect(cookieValue(staff, 'refresh_token_staff')).toBeTruthy();
      expect(cookieValue(staff, 'refresh_token')).toBeUndefined();

      await signup(email('customer-cookie')).expect(201);
      const customer = await loginAs(
        email('customer-cookie'),
        'customer',
      ).expect(200);
      expect(cookieValue(customer, 'refresh_token')).toBeTruthy();
      expect(cookieValue(customer, 'refresh_token_staff')).toBeUndefined();
    });

    it('다른 쪽 로그인 창이면 비밀번호가 맞아도 403 WRONG_LOGIN_AUDIENCE이고 쿠키 · 로그인 묶음을 만들지 않는다', async () => {
      await staffAccount('wrong-staff', 'OPERATOR');
      await signup(email('wrong-customer')).expect(201);
      const { rows: before } = await pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM refresh_families f JOIN users u ON u.id = f.user_id WHERE u.email IN ($1, $2)',
        [email('wrong-staff'), email('wrong-customer')],
      );

      const staffAtCustomer = await loginAs(
        email('wrong-staff'),
        'customer',
      ).expect(403);
      expect(code(staffAtCustomer)).toBe('WRONG_LOGIN_AUDIENCE');
      expect((staffAtCustomer.body as ErrorBody).error.details).toEqual({
        role: 'OPERATOR',
      });
      expect(setCookieNames(staffAtCustomer)).not.toContain('refresh_token');
      expect(setCookieNames(staffAtCustomer)).not.toContain(
        'refresh_token_staff',
      );

      const customerAtStaff = await loginAs(
        email('wrong-customer'),
        'backoffice',
      ).expect(403);
      expect(code(customerAtStaff)).toBe('WRONG_LOGIN_AUDIENCE');

      const { rows: after } = await pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM refresh_families f JOIN users u ON u.id = f.user_id WHERE u.email IN ($1, $2)',
        [email('wrong-staff'), email('wrong-customer')],
      );
      expect(after[0]?.n).toBe(before[0]?.n);
      // 비밀번호는 맞았으므로 실패로 세지 않는다
      await loginAs(email('wrong-staff'), 'backoffice').expect(200);
    });

    it('갱신 · 로그아웃은 그쪽 쿠키만 쓰고, 한쪽 로그아웃은 다른 쪽 로그인을 끊지 않는다', async () => {
      await staffAccount('both-staff', 'ADMIN');
      await signup(email('both-customer')).expect(201);
      const staff = await loginAs(email('both-staff'), 'backoffice').expect(
        200,
      );
      const customer = await loginAs(email('both-customer'), 'customer').expect(
        200,
      );
      // 한 브라우저라 두 쿠키가 함께 실린다
      const jar = `refresh_token=${cookieValue(customer, 'refresh_token')}; refresh_token_staff=${cookieValue(staff, 'refresh_token_staff')}`;

      const renewedStaff = await refreshAs('backoffice', jar).expect(200);
      expect(cookieValue(renewedStaff, 'refresh_token_staff')).toBeTruthy();
      expect(cookieValue(renewedStaff, 'refresh_token')).toBeUndefined();
      const staffMe = await request(app.getHttpServer())
        .get('/api/v1/me')
        .set(
          'Authorization',
          `Bearer ${refreshResponseSchema.parse(renewedStaff.body).accessToken}`,
        )
        .expect(200);
      expect(meResponseSchema.parse(staffMe.body).role).toBe('ADMIN');

      const renewedCustomer = await refreshAs('customer', jar).expect(200);
      expect(cookieValue(renewedCustomer, 'refresh_token')).toBeTruthy();

      // 관리자 쪽 로그아웃은 관리자 쿠키만 지운다
      const jar2 = `refresh_token=${cookieValue(renewedCustomer, 'refresh_token')}; refresh_token_staff=${cookieValue(renewedStaff, 'refresh_token_staff')}`;
      const out = await logoutAs('backoffice', jar2).expect(204);
      expect(cookieValue(out, 'refresh_token_staff')).toBe('');
      expect(cookieValue(out, 'refresh_token')).toBeUndefined();
      await refreshAs('backoffice', jar2).expect(401);
      await refreshAs('customer', jar2).expect(200);
    });

    it('헤더가 없으면 고객 쪽으로 보고, 다른 쪽 계정의 토큰으로는 갱신되지 않는다', async () => {
      await staffAccount('legacy-staff', 'OPERATOR');
      const staff = await loginAs(email('legacy-staff'), 'backoffice').expect(
        200,
      );
      const token = cookieValue(staff, 'refresh_token_staff')!;
      // 관리자 쿠키가 생기기 전 운영자가 받은 고객 쿠키처럼, 관리자 토큰을 고객 쿠키 이름으로 보낸다
      expect(code(await refresh(token).expect(401))).toBe('UNAUTHORIZED');
      // 끊긴 묶음이라 관리자 쪽으로도 더 쓰지 못하고 다시 로그인한다
      await refreshAs('backoffice', `refresh_token_staff=${token}`).expect(401);
    });
  });

  it('이메일 단위가 막혀도 신뢰 기기는 로그인되고, 쿠키 없는 시도만 429', async () => {
    const res = await signup(email('device')).expect(201);
    const name = setCookieNames(res).find((n) =>
      n.startsWith('trusted_device_'),
    )!;
    const device = `${name}=${cookieValue(res, name)}`;
    await pool.query('DELETE FROM login_attempts');
    // 다른 IP들에서 이 계정을 노려 이메일 단위가 거부 중인 상태
    const emailKey = `EMAIL:${new AuthKeys(process.env.JWT_SECRET ?? '').subjectHash(email('device'))}`;
    await pool.query(
      `INSERT INTO login_attempts (subject_key, failed_count, window_started_at, delay_until)
       VALUES ($1, 50, now(), now() + interval '5 minutes')`,
      [emailKey],
    );
    expect(code(await login(email('device')).expect(429))).toBe('RATE_LIMITED');
    await login(email('device'), password, device).expect(200);
  });
});
