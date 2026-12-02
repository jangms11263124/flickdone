import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import request, { type Response } from 'supertest';
import { App } from 'supertest/types';
import { sha256Hex } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { Mailer, type Mail } from '../src/mail/mailer';
import {
  adminUserListResponseSchema,
  adminUserSchema,
} from '../src/users/admin-users.schema';
import { createLocalTestDatabase } from './support/local-test-database';
import { AGREEMENTS, SIGNUP_PROFILE } from './support/order-auth.fixture';

/** 사용자 관리·초대 수락 (docs/api.md 2장·9장, ERD 5.3·5.9). 메일은 가짜 발송기로 받는다 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const code = (res: Response) => (res.body as ErrorBody).error.code;
type Role = 'CUSTOMER' | 'OPERATOR' | 'ADMIN';
type Account = {
  email: string;
  publicId: string;
  token: string;
  refresh: string;
};

function cookieValue(res: Response, name: string): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const line = header?.find((c) => c.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(';')[0] ?? '';
}

describeIfDb('사용자 관리 API (e2e)', () => {
  let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
  let app: INestApplication<App>;
  let admin: Account;
  const mails: Mail[] = [];
  const password = randomBytes(12).toString('base64url');
  let seq = 0;
  const nextEmail = (name: string) => `${name}-${++seq}@users.e2e.test`;

  const http = () => request(app.getHttpServer());
  const db = () => context.db;
  const auth = (token: string) => `Bearer ${token}`;
  const list = (query = '', token = admin.token) =>
    http().get(`/api/v1/admin/users${query}`).set('Authorization', auth(token));
  const invite = (body: object, token = admin.token) =>
    http()
      .post('/api/v1/admin/users/invite')
      .set('Authorization', auth(token))
      .send(body);
  const reinvite = (userId: string, token = admin.token) =>
    http()
      .post(`/api/v1/admin/users/${userId}/reinvite`)
      .set('Authorization', auth(token));
  const patch = (userId: string, body: object, token = admin.token) =>
    http()
      .patch(`/api/v1/admin/users/${userId}`)
      .set('Authorization', auth(token))
      .send(body);
  const accept = (token: string, pw = password) =>
    http().post('/api/v1/auth/accept-invite').send({ token, password: pw });
  const login = (email: string) =>
    http()
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email, password });
  /** 그 계정 쪽 refresh 쿠키로 갱신한다(고객 refresh_token, 운영자 · 관리자 refresh_token_staff) */
  const refresh = (account: { refresh: string; staff: boolean }) =>
    http()
      .post('/api/v1/auth/refresh')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .set('X-Auth-Audience', account.staff ? 'backoffice' : 'customer')
      .set(
        'Cookie',
        `${account.staff ? 'refresh_token_staff' : 'refresh_token'}=${account.refresh}`,
      );
  const me = (token: string) =>
    http().get('/api/v1/me').set('Authorization', auth(token));

  /**
   * 가입 후 역할을 DB에서 바꾼 활성 계정 (역할은 요청마다 DB에서 읽으므로 토큰은 그대로 쓸 수 있다).
   * 운영자 · 관리자는 다시 로그인해 관리자 쪽 refresh 쿠키(refresh_token_staff)를 받는다
   */
  async function account(role: Role, name = role.toLowerCase()) {
    const email = nextEmail(name);
    const res = await http()
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email, password, ...SIGNUP_PROFILE, agreements: AGREEMENTS })
      .expect(201);
    const body = res.body as {
      accessToken: string;
      user: { publicId: string };
    };
    await db().update(s.users).set({ role }).where(eq(s.users.email, email));
    const staff = role !== 'CUSTOMER';
    const session = staff ? await login(email).expect(200) : res;
    return {
      email,
      publicId: body.user.publicId,
      token: (session.body as { accessToken: string }).accessToken,
      refresh: cookieValue(
        session,
        staff ? 'refresh_token_staff' : 'refresh_token',
      ),
      staff,
    };
  }
  /** 마지막으로 그 주소에 보낸 초대 메일의 토큰 */
  function mailedToken(email: string): string {
    const mail = mails.findLast((m) => m.to === email);
    const link = /https?:\/\/\S+/.exec(mail?.text ?? '')?.[0];
    return new URL(link ?? 'https://none').searchParams.get('token') ?? '';
  }
  async function invited(role: 'OPERATOR' | 'ADMIN' = 'OPERATOR') {
    const email = nextEmail('invited');
    const res = await invite({ email, role }).expect(201);
    const { publicId } = res.body as { publicId: string };
    return { email, publicId, token: mailedToken(email) };
  }
  async function row(email: string) {
    const [user] = await db()
      .select()
      .from(s.users)
      .where(eq(s.users.email, email));
    if (!user) throw new Error(`사용자 없음: ${email}`);
    return user;
  }
  /**
   * 별도 연결로 사용자 행을 잠근 채 요청을 보내고, 요청이 그 잠금을 기다리기 시작하면 `change`(`$1` = 사용자 id)를 커밋한다.
   * → 요청이 잠금을 쥔 뒤 다시 확인하는 경로를 시간에 기대지 않고 시험한다
   */
  async function whileLocked(
    userId: string,
    send: () => Promise<Response>,
    change: string,
  ): Promise<Response> {
    const client = await context.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE',
        [userId],
      );
      const pending = send();
      for (let waited = 0; ; waited += 20) {
        const { rows } = await context.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (rows[0]?.n) break;
        if (waited > 5000) throw new Error('요청이 잠금을 기다리지 않음');
        await new Promise((r) => setTimeout(r, 20));
      }
      for (const statement of change.split(';')) {
        await client.query(statement, [userId]);
      }
      await client.query('COMMIT');
      return await pending;
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    context = await createLocalTestDatabase();
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DRIZZLE)
      .useValue(context.db)
      .overrideProvider(Mailer)
      .useValue({
        send: (mail: Mail) => {
          if (mail.to.startsWith('mailfail')) throw new Error('SMTP 연결 실패');
          mails.push(mail);
          return Promise.resolve();
        },
      })
      .compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    admin = await account('ADMIN', 'admin');
  });

  // 가입·초대 수락 호출 제한(IP당 1시간 10회)이 테스트 사이에 쌓이지 않게
  beforeEach(() => db().delete(s.rateLimitCounters));

  afterAll(async () => {
    await app?.close();
    await context?.dispose();
  });

  describe('권한', () => {
    it('토큰이 없으면 401 LOGIN_REQUIRED', async () => {
      expect(code(await http().get('/api/v1/admin/users').expect(401))).toBe(
        'LOGIN_REQUIRED',
      );
    });

    it('고객·운영자는 모든 사용자 관리 API에서 403', async () => {
      const target = await account('OPERATOR', 'target');
      for (const role of ['CUSTOMER', 'OPERATOR'] as const) {
        const { token } = await account(role);
        for (const res of [
          await list('', token),
          await invite({ email: nextEmail('x') }, token),
          await reinvite(target.publicId, token),
          await patch(target.publicId, { status: 'DISABLED' }, token),
        ]) {
          expect([res.status, code(res)]).toEqual([403, 'FORBIDDEN']);
        }
      }
    });
  });

  describe('GET /admin/users', () => {
    it('탈퇴 계정은 빼고 최신순, 형식은 스키마와 같다', async () => {
      const older = await account('CUSTOMER', 'older');
      const newer = await account('CUSTOMER', 'newer');
      const gone = await account('CUSTOMER', 'gone');
      await db()
        .update(s.users)
        .set({ deletedAt: new Date() })
        .where(eq(s.users.email, gone.email));

      const body = adminUserListResponseSchema.parse(
        (await list('?size=100').expect(200)).body,
      );
      const emails = body.items.map((u) => u.email);
      expect(emails).not.toContain(gone.email);
      expect(emails.indexOf(newer.email)).toBeLessThan(
        emails.indexOf(older.email),
      );
      const [alive] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(s.users)
        .where(sql`${s.users.deletedAt} IS NULL`);
      expect(body.total).toBe(alive?.n);
    });

    it('role·status로 거른다', async () => {
      await invited();
      const ops = adminUserListResponseSchema.parse(
        (await list('?role=OPERATOR&status=INVITED&size=100').expect(200)).body,
      );
      expect(ops.items.length).toBeGreaterThan(0);
      expect(
        ops.items.every((u) => u.role === 'OPERATOR' && u.status === 'INVITED'),
      ).toBe(true);
    });

    it('잘못된 page·size·role은 400', async () => {
      for (const q of ['?page=0', '?size=101', '?role=BOSS']) {
        expect(code(await list(q).expect(400))).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('POST /admin/users/invite', () => {
    it('INVITED 운영자를 만들고 커밋 뒤 7일짜리 링크를 메일로 보낸다', async () => {
      const email = nextEmail('new');
      const res = await invite({
        email: `  ${email.toUpperCase()} `,
        name: '김운영',
      }).expect(201);
      const user = adminUserSchema.parse(res.body);
      expect(user).toMatchObject({
        email,
        name: '김운영',
        role: 'OPERATOR',
        status: 'INVITED',
      });

      const mail = mails.at(-1);
      expect(mail?.to).toBe(email);
      expect(mail?.text).toContain('/accept-invite?token=');
      const [token] = await db()
        .select()
        .from(s.userTokens)
        .where(eq(s.userTokens.userId, (await row(email)).id));
      expect(token).toMatchObject({
        purpose: 'INVITE',
        usedAt: null,
        revokedAt: null,
      });
      expect(token?.tokenHash).toBe(sha256Hex(mailedToken(email))); // 원문은 DB에 없음
      const days =
        ((token?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThan(7.01);
    });

    it('role ADMIN으로도 초대한다', async () => {
      const email = nextEmail('admin-invite');
      await invite({ email, role: 'ADMIN' }).expect(201);
      expect((await row(email)).role).toBe('ADMIN');
    });

    it('고객 역할, 잘못된 이메일, 모르는 필드는 400', async () => {
      for (const body of [
        { email: nextEmail('c'), role: 'CUSTOMER' },
        { email: 'not-an-email' },
        { email: nextEmail('c'), extra: 1 },
      ]) {
        expect(code(await invite(body).expect(400))).toBe('VALIDATION_FAILED');
      }
    });

    it('이미 있는 이메일(대소문자만 달라도, 고객 계정도)은 409이고 메일을 보내지 않는다', async () => {
      const customer = await account('CUSTOMER');
      const before = mails.length;
      const res = await invite({ email: customer.email.toUpperCase() }).expect(
        409,
      );
      expect(code(res)).toBe('EMAIL_ALREADY_EXISTS');
      expect(mails.length).toBe(before);
    });

    it('같은 이메일로 동시에 두 번 초대하면 하나만 된다', async () => {
      const email = nextEmail('race');
      const statuses = (
        await Promise.all([invite({ email }), invite({ email })])
      ).map((r) => r.status);
      expect(statuses.toSorted((x, y) => x - y)).toEqual([201, 409]);
    });

    it('메일 발송이 실패해도 201이고 계정은 INVITED로 남는다', async () => {
      const email = nextEmail('mailfail');
      await invite({ email }).expect(201);
      expect((await row(email)).status).toBe('INVITED');
    });
  });

  describe('POST /admin/users/{userId}/reinvite', () => {
    it('이전 링크를 막고 새 링크를 보낸다', async () => {
      const user = await invited();
      await reinvite(user.publicId).expect(204);
      const fresh = mailedToken(user.email);
      expect(fresh).not.toBe(user.token);
      expect(code(await accept(user.token).expect(400))).toBe('TOKEN_INVALID');
      await accept(fresh).expect(204);
    });

    it('ACTIVE·DISABLED 계정은 409 INVALID_STATUS_TRANSITION', async () => {
      const active = await account('OPERATOR');
      const disabled = await account('OPERATOR');
      await patch(disabled.publicId, { status: 'DISABLED' }).expect(200);
      for (const target of [active, disabled]) {
        expect(code(await reinvite(target.publicId).expect(409))).toBe(
          'INVALID_STATUS_TRANSITION',
        );
      }
    });

    it('없는 사용자·탈퇴 계정은 404', async () => {
      const gone = await invited();
      await db()
        .update(s.users)
        .set({ deletedAt: new Date() })
        .where(eq(s.users.email, gone.email));
      for (const id of ['usr_nobody', gone.publicId]) {
        expect(code(await reinvite(id).expect(404))).toBe('NOT_FOUND');
      }
    });
  });

  describe('PATCH /admin/users/{userId}', () => {
    it('OPERATOR ↔ ADMIN: tokenVersion +1, 대상의 access·refresh 토큰은 다음 요청부터 401', async () => {
      const op = await account('OPERATOR');
      const before = await row(op.email);
      await db()
        .insert(s.userTokens)
        .values({
          id: randomUUID(),
          userId: before.id,
          purpose: 'PASSWORD_RESET',
          tokenHash: sha256Hex(randomUUID()),
          expiresAt: new Date(Date.now() + 3_600_000),
        });
      const up = adminUserSchema.parse(
        (await patch(op.publicId, { role: 'ADMIN' }).expect(200)).body,
      );
      expect(up.role).toBe('ADMIN');
      expect((await row(op.email)).tokenVersion).toBe(before.tokenVersion + 1);
      // 토큰 버전과 별개로 로그인 묶음·쓰지 않은 재설정 토큰도 폐기됨 (ERD 5.9).
      // refresh 호출 전에 본다 (refresh가 버전이 다른 묶음을 스스로 폐기하므로)
      const families = await db()
        .select({ revokedAt: s.refreshFamilies.revokedAt })
        .from(s.refreshFamilies)
        .where(eq(s.refreshFamilies.userId, before.id));
      const resets = await db()
        .select({ revokedAt: s.userTokens.revokedAt })
        .from(s.userTokens)
        .where(eq(s.userTokens.userId, before.id));
      expect(families.length).toBeGreaterThan(0);
      expect([...families, ...resets].every((t) => t.revokedAt)).toBe(true);
      expect(code(await me(op.token).expect(401))).toBe('UNAUTHORIZED');
      expect(code(await refresh(op).expect(401))).toBe('UNAUTHORIZED');

      // 다시 로그인하면 새 역할로 동작하고, 내리면 같은 방식으로 끊긴다
      const token = (await login(op.email).expect(200)).body as {
        accessToken: string;
      };
      await list('', token.accessToken).expect(200);
      await patch(op.publicId, { role: 'OPERATOR' }).expect(200);
      await list('', token.accessToken).expect(401);
    });

    it('고객 ↔ 직원 역할 변경은 409 ROLE_CHANGE_NOT_ALLOWED', async () => {
      const customer = await account('CUSTOMER');
      const op = await account('OPERATOR');
      for (const [target, role] of [
        [customer, 'OPERATOR'],
        [customer, 'ADMIN'],
        [op, 'CUSTOMER'],
      ] as const) {
        expect(code(await patch(target.publicId, { role }).expect(409))).toBe(
          'ROLE_CHANGE_NOT_ALLOWED',
        );
      }
    });

    it('비활성화(고객 포함): 로그인 401 INVALID_CREDENTIALS, 기존 토큰 401', async () => {
      const customer = await account('CUSTOMER');
      const res = await patch(customer.publicId, { status: 'DISABLED' }).expect(
        200,
      );
      expect((res.body as { status: string }).status).toBe('DISABLED');
      expect(code(await login(customer.email).expect(401))).toBe(
        'INVALID_CREDENTIALS',
      );
      await me(customer.token).expect(401);
      await refresh(customer).expect(401);
    });

    it('초대 대기 계정 비활성화: 초대 링크가 막힌다', async () => {
      const user = await invited();
      await patch(user.publicId, { status: 'DISABLED' }).expect(200);
      expect(code(await accept(user.token).expect(400))).toBe('TOKEN_INVALID');
    });

    it('재활성화: 비밀번호가 있으면 ACTIVE, 비활성화 전 토큰은 계속 무효', async () => {
      const op = await account('OPERATOR');
      await patch(op.publicId, { status: 'DISABLED' }).expect(200);
      const res = await patch(op.publicId, { status: 'ACTIVE' }).expect(200);
      expect((res.body as { status: string }).status).toBe('ACTIVE');
      await me(op.token).expect(401);
      await login(op.email).expect(200);
    });

    it('재활성화: 비밀번호 없는 초대 계정은 INVITED로 돌아가고 재초대로 수락한다', async () => {
      const user = await invited();
      await patch(user.publicId, { status: 'DISABLED' }).expect(200);
      const res = await patch(user.publicId, { status: 'ACTIVE' }).expect(200);
      expect((res.body as { status: string }).status).toBe('INVITED');
      await accept(user.token).expect(400); // 비활성화 때 막힌 옛 링크는 그대로 무효
      await reinvite(user.publicId).expect(204);
      await accept(mailedToken(user.email)).expect(204);
    });

    it('초대 대기 계정을 ACTIVE로 바로 바꾸면 409', async () => {
      const user = await invited();
      expect(
        code(await patch(user.publicId, { status: 'ACTIVE' }).expect(409)),
      ).toBe('INVALID_STATUS_TRANSITION');
    });

    it('초대 대기 계정의 역할만 바꾸면 링크가 그대로 동작하고 바뀐 역할로 활성화된다', async () => {
      const user = await invited('OPERATOR');
      await patch(user.publicId, { role: 'ADMIN' }).expect(200);
      await accept(user.token).expect(204);
      expect(await row(user.email)).toMatchObject({
        role: 'ADMIN',
        status: 'ACTIVE',
      });
    });

    it('role·status를 함께 보내면 둘 다 바뀌고 tokenVersion은 한 번만 오른다', async () => {
      const op = await account('OPERATOR');
      await patch(op.publicId, { status: 'DISABLED' }).expect(200);
      const before = (await row(op.email)).tokenVersion;
      await patch(op.publicId, { role: 'ADMIN', status: 'ACTIVE' }).expect(200);
      expect(await row(op.email)).toMatchObject({
        role: 'ADMIN',
        status: 'ACTIVE',
        tokenVersion: before + 1,
      });
    });

    it('지금과 같은 값이면 200이고 토큰을 끊지 않는다', async () => {
      const op = await account('OPERATOR');
      const before = (await row(op.email)).tokenVersion;
      await patch(op.publicId, { role: 'OPERATOR', status: 'ACTIVE' }).expect(
        200,
      );
      expect((await row(op.email)).tokenVersion).toBe(before);
      await me(op.token).expect(200);
      await refresh(op).expect(200);
    });

    it('자기 자신은 같은 값이어도 409 LAST_ADMIN', async () => {
      for (const body of [
        { role: 'OPERATOR' },
        { status: 'DISABLED' },
        { role: 'ADMIN' },
      ]) {
        expect(code(await patch(admin.publicId, body).expect(409))).toBe(
          'LAST_ADMIN',
        );
      }
    });

    it('두 관리자가 동시에 서로를 강등하면 한쪽만 되고 다른 쪽은 401', async () => {
      const a = await account('ADMIN');
      const b = await account('ADMIN');
      const statuses = (
        await Promise.all([
          patch(b.publicId, { role: 'OPERATOR' }, a.token),
          patch(a.publicId, { role: 'OPERATOR' }, b.token),
        ])
      ).map((r) => r.status);
      expect(statuses.toSorted((x, y) => x - y)).toEqual([200, 401]);
      const roles = [(await row(a.email)).role, (await row(b.email)).role];
      expect(roles.toSorted((x, y) => x.localeCompare(y))).toEqual([
        'ADMIN',
        'OPERATOR',
      ]);
    });

    it('요청한 관리자가 잠금을 기다리는 동안 바뀌면(가드 통과 뒤) 401이고 대상은 그대로', async () => {
      const a = await account('ADMIN');
      const target = await account('OPERATOR');
      const res = await whileLocked(
        (await row(a.email)).id,
        () =>
          patch(target.publicId, { status: 'DISABLED' }, a.token).then(
            (r) => r,
          ),
        'UPDATE users SET token_version = token_version + 1 WHERE id = $1',
      );
      expect([res.status, code(res)]).toEqual([401, 'UNAUTHORIZED']);
      expect((await row(target.email)).status).toBe('ACTIVE');
    });

    it('빈 본문, status INVITED, 모르는 필드는 400', async () => {
      const op = await account('OPERATOR');
      for (const body of [
        {},
        { status: 'INVITED' },
        { role: 'ADMIN', extra: 1 },
      ]) {
        expect(code(await patch(op.publicId, body).expect(400))).toBe(
          'VALIDATION_FAILED',
        );
      }
    });

    it('없는 사용자·탈퇴 계정은 404', async () => {
      const gone = await account('CUSTOMER');
      await db()
        .update(s.users)
        .set({ deletedAt: new Date() })
        .where(eq(s.users.email, gone.email));
      for (const id of ['usr_nobody', gone.publicId]) {
        expect(code(await patch(id, { status: 'DISABLED' }).expect(404))).toBe(
          'NOT_FOUND',
        );
      }
    });
  });

  describe('POST /auth/accept-invite', () => {
    it('비밀번호를 정하면 ACTIVE가 되고 초대받은 역할로 로그인된다', async () => {
      const user = await invited('ADMIN');
      await accept(user.token).expect(204);
      const after = await row(user.email);
      expect(after).toMatchObject({ status: 'ACTIVE', role: 'ADMIN' });
      expect(after.passwordHash).toBeTruthy();
      const res = await login(user.email).expect(200);
      expect((res.body as { user: { role: string } }).user.role).toBe('ADMIN');
    });

    it('이미 쓴 링크, 만료된 링크, 탈퇴 계정의 링크, 모르는 토큰은 400 TOKEN_INVALID', async () => {
      const used = await invited();
      await accept(used.token).expect(204);
      const expired = await invited();
      await db()
        .update(s.userTokens)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(s.userTokens.userId, (await row(expired.email)).id));
      const gone = await invited();
      await db()
        .update(s.users)
        .set({ deletedAt: new Date() })
        .where(eq(s.users.email, gone.email));
      for (const token of [
        used.token,
        expired.token,
        gone.token,
        'unknown-token',
      ]) {
        expect(code(await accept(token).expect(400))).toBe('TOKEN_INVALID');
      }
      expect((await row(expired.email)).status).toBe('INVITED');
    });

    it('같은 링크로 동시에 두 번 수락하면 하나만 된다', async () => {
      const user = await invited();
      const statuses = (
        await Promise.all([accept(user.token), accept(user.token)])
      ).map((r) => r.status);
      expect(statuses.toSorted((x, y) => x - y)).toEqual([204, 400]);
    });

    it('수락이 비활성화를 기다렸다가 비활성화가 먼저 끝나면 400', async () => {
      const user = await invited();
      const res = await whileLocked(
        (await row(user.email)).id,
        () => accept(user.token).then((r) => r),
        "UPDATE users SET status = 'DISABLED' WHERE id = $1; UPDATE user_tokens SET revoked_at = now() WHERE user_id = $1",
      );
      expect([res.status, code(res)]).toEqual([400, 'TOKEN_INVALID']);
      expect((await row(user.email)).status).toBe('DISABLED');
    });

    it('비밀번호 7자·129자, 토큰 없음은 400 VALIDATION_FAILED', async () => {
      const user = await invited();
      for (const body of [
        { token: user.token, password: 'a'.repeat(7) },
        { token: user.token, password: 'a'.repeat(129) },
        { password },
      ]) {
        const res = await http()
          .post('/api/v1/auth/accept-invite')
          .send(body)
          .expect(400);
        expect(code(res)).toBe('VALIDATION_FAILED');
      }
      await accept(user.token).expect(204); // 형식 오류는 토큰을 쓰지 않음
    });

    it('같은 IP에서 1시간에 11번째 요청은 429', async () => {
      for (let i = 0; i < 10; i++) await accept(`bogus-${i}`).expect(400);
      expect(code(await accept('bogus-last').expect(429))).toBe('RATE_LIMITED');
    });
  });

  it('처음부터 끝까지: 초대 → 수락 → 로그인 → 운영자 API → 비활성화 → 같은 토큰 401', async () => {
    const user = await invited('OPERATOR');
    await accept(user.token).expect(204);
    const { accessToken } = (await login(user.email).expect(200)).body as {
      accessToken: string;
    };
    const reviewTasks = () =>
      http()
        .get('/api/v1/admin/review-tasks')
        .set('Authorization', auth(accessToken));
    await reviewTasks().expect(200);
    await patch(user.publicId, { status: 'DISABLED' }).expect(200);
    expect(code(await reviewTasks().expect(401))).toBe('UNAUTHORIZED');
  });

  it('첫 관리자 스크립트: 초대 대기 ADMIN을 만들고 링크를 출력, 다시 돌리면 새 링크, 활성 계정은 거부', async () => {
    const email = nextEmail('first-admin');
    const run = () =>
      spawnSync(
        process.execPath,
        ['-r', 'ts-node/register', 'src/users/admin-invite.ts', '--', email],
        {
          cwd: resolve(__dirname, '..'),
          encoding: 'utf8',
          env: {
            ...process.env,
            DATABASE_URL: context.pool.options.connectionString,
            APP_ORIGIN: 'https://app.test',
            TS_NODE_TRANSPILE_ONLY: '1',
          },
        },
      );
    const tokenOf = (out: string) =>
      new URL(
        /https:\/\/app\.test\S+/.exec(out)?.[0] ?? 'https://none',
      ).searchParams.get('token') ?? '';

    const first = run();
    expect(first.status).toBe(0);
    expect(await row(email)).toMatchObject({
      role: 'ADMIN',
      status: 'INVITED',
    });
    const second = run();
    expect(second.status).toBe(0);
    await accept(tokenOf(first.stdout)).expect(400);
    await accept(tokenOf(second.stdout)).expect(204);
    expect(run().status).toBe(1);
  }, 60_000);
});
