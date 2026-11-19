import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import request from 'supertest';
import { AuthKeys, sha256Hex } from '../src/auth/auth-crypto';
import { meResponseSchema } from '../src/auth/auth.controller';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';
import { PG_POOL } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { Mailer, type Mail } from '../src/mail/mailer';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * -190 비밀번호 재설정·내 정보 수정 동작표 (docs/api.md 2장, docs/erd.md 5.3·5.8·5.9).
 * 메일은 가짜 발송기로 받는다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('비밀번호 재설정·내 정보 수정 (e2e)', () => {
  let harness: OrderAuthHarness;
  const mails: Mail[] = [];
  let mailResult = () => Promise.resolve(); // 발송 결과만 바꿔 끼운다
  const newPassword = randomBytes(12).toString('base64url');

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(Mailer).useValue({
        send: (mail: Mail) => {
          mails.push(mail);
          return mailResult();
        },
      }),
    );
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    mails.length = 0;
    mailResult = () => Promise.resolve();
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
    await harness.db.execute(sql`DELETE FROM login_attempts`);
  });

  const server = () => harness.app.getHttpServer();
  const code = (res: request.Response) => (res.body as ErrorBody).error.code;
  const reset = (body: object) =>
    request(server())
      .post('/api/v1/auth/password-reset')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send(body);
  const login = (email: string, password: string, cookie?: string) => {
    const req = request(server())
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email, password });
    return cookie ? req.set('Cookie', cookie) : req;
  };
  const patchMe = (account: OrderLogin, body: object) =>
    request(server())
      .patch('/api/v1/me')
      .set('Authorization', account.authorization)
      .send(body);
  const tokenOf = (mail: Mail | undefined) =>
    new URL(/https?:\/\/\S+/.exec(mail?.text ?? '')![0]).searchParams.get(
      'token',
    )!;
  /** 메일 링크가 가리키는 프론트 화면 주소 */
  const linkPathOf = (mail: Mail | undefined) =>
    new URL(/https?:\/\/\S+/.exec(mail?.text ?? '')![0]).pathname;
  const resetTokens = (userId: string) =>
    harness.db
      .select()
      .from(s.userTokens)
      .where(
        and(
          eq(s.userTokens.userId, userId),
          eq(s.userTokens.purpose, 'PASSWORD_RESET'),
        ),
      );
  const userRow = async (id: string) =>
    (await harness.db.select().from(s.users).where(eq(s.users.id, id)))[0]!;

  /** 재설정 메일을 받아 그 링크의 토큰을 돌려준다 */
  async function mailedToken(account: OrderLogin) {
    await reset({ email: account.user.email }).expect(202);
    const mail = mails.at(-1);
    expect(mail?.to).toBe(account.user.email);
    return tokenOf(mail);
  }

  /** 요청이 계정 행 잠금을 기다리는 동안 다른 트랜잭션이 계정을 바꾸고 커밋한다 */
  async function whileLocked(
    userId: string,
    send: () => Promise<request.Response>,
    change: (client: PoolClient) => Promise<unknown>,
  ) {
    const pool = harness.app.get<Pool>(PG_POOL);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [
        userId,
      ]);
      const pending = send();
      for (let waited = 0; ; waited += 20) {
        // 다른 연결로 본다 (트랜잭션 안에서는 pg_stat_activity가 처음 본 값으로 고정)
        const { rows } = await pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (rows[0]?.n) break;
        if (waited > 5000) throw new Error('요청이 잠금을 기다리지 않음');
        await new Promise((r) => setTimeout(r, 20));
      }
      await change(client);
      await client.query('COMMIT');
      return await pending;
    } finally {
      client.release();
    }
  }

  describe('POST /auth/password-reset 메일 요청', () => {
    it('ACTIVE 계정은 202와 함께 1시간짜리 재설정 링크를 메일로 받는다', async () => {
      const account = await registerAndLogin(harness);
      const res = await reset({
        email: `  ${account.user.email.toUpperCase()} `,
      }).expect(202);
      expect(res.body).toEqual({});
      expect(mails).toHaveLength(1);
      expect(mails[0]?.text).toContain('/password-reset?token=');
      // 고객 계정은 고객 재설정 화면으로 간다
      expect(linkPathOf(mails[0])).toBe('/password-reset');
      const [row] = await resetTokens(account.user.id);
      expect(row?.tokenHash).toBe(sha256Hex(tokenOf(mails[0]))); // DB에는 해시만
      const ttl = row!.expiresAt.getTime() - row!.createdAt.getTime();
      expect(Math.round(ttl / 60_000)).toBe(60);
    });

    it('운영자·관리자 계정의 재설정 링크는 관리자 쪽 재설정 화면으로 간다', async () => {
      for (const role of ['OPERATOR', 'ADMIN'] as const) {
        const account = await registerAndLogin(harness, role);
        await reset({ email: account.user.email }).expect(202);
        const mail = mails.at(-1);
        expect(mail?.to).toBe(account.user.email);
        expect(linkPathOf(mail)).toBe('/backoffice/password-reset');
      }
    });

    it('없는 이메일, INVITED·DISABLED·탈퇴 계정도 같은 202이고 메일·토큰은 없다', async () => {
      const invited = await registerAndLogin(harness);
      const disabled = await registerAndLogin(harness);
      const gone = await registerAndLogin(harness);
      await harness.db
        .update(s.users)
        .set({ status: 'INVITED' })
        .where(eq(s.users.id, invited.user.id));
      await harness.db
        .update(s.users)
        .set({ status: 'DISABLED' })
        .where(eq(s.users.id, disabled.user.id));
      await harness.db
        .update(s.users)
        .set({ deletedAt: new Date() })
        .where(eq(s.users.id, gone.user.id));
      for (const email of [
        'nobody@example.invalid',
        invited.user.email,
        disabled.user.email,
        gone.user.email,
      ]) {
        const res = await reset({ email }).expect(202);
        expect(res.body).toEqual({});
      }
      expect(mails).toHaveLength(0);
      for (const account of [invited, disabled, gone]) {
        expect(await resetTokens(account.user.id)).toHaveLength(0);
      }
    });

    it('이메일당 1시간 3번까지 보내고 4번째는 202만, 마지막 링크만 쓸 수 있다', async () => {
      const account = await registerAndLogin(harness);
      const tokens = [];
      for (let i = 0; i < 3; i += 1) tokens.push(await mailedToken(account));
      await reset({ email: account.user.email }).expect(202);
      expect(mails).toHaveLength(3);
      expect(await resetTokens(account.user.id)).toHaveLength(3);

      for (const token of tokens.slice(0, 2)) {
        const res = await reset({ token, password: newPassword }).expect(400);
        expect(code(res)).toBe('TOKEN_INVALID');
      }
      await reset({ token: tokens[2], password: newPassword }).expect(204);
    });

    it('메일 발송을 기다리지 않고, 발송이 실패해도 같은 202', async () => {
      const account = await registerAndLogin(harness);
      mailResult = () => new Promise(() => {}); // 끝나지 않는 발송: 기다리면 이 요청이 시간 초과
      await reset({ email: account.user.email }).expect(202);
      mailResult = () => Promise.reject(new Error('SMTP down'));
      await reset({ email: account.user.email }).expect(202);
      expect(mails).toHaveLength(2);
    });

    it('1시간이 지난 요청은 세지 않는다', async () => {
      const account = await registerAndLogin(harness);
      for (let i = 0; i < 3; i += 1) await mailedToken(account);
      await harness.db
        .update(s.userTokens)
        .set({ createdAt: sql`now() - interval '61 minutes'` })
        .where(eq(s.userTokens.userId, account.user.id));
      await mailedToken(account);
      expect(mails).toHaveLength(4);
    });

    it('같은 이메일로 동시에 보내도 메일은 3통까지', async () => {
      const account = await registerAndLogin(harness);
      const statuses = await Promise.all(
        Array.from({ length: 5 }, () =>
          reset({ email: account.user.email }).then((r) => r.status),
        ),
      );
      expect(statuses).toEqual([202, 202, 202, 202, 202]);
      expect(mails).toHaveLength(3);
      expect(await resetTokens(account.user.id)).toHaveLength(3);
    });
  });

  describe('POST /auth/password-reset 변경', () => {
    it('바꾸면 옛 비밀번호·토큰은 못 쓰고, 새 비밀번호로 로그인된다', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      const res = await reset({ token, password: newPassword }).expect(204);

      const device = (res.headers['set-cookie'] as unknown as string[]).find(
        (c) => c.startsWith('trusted_device_'),
      );
      expect(device).toMatch(/Path=\/api\/v1\/auth/);
      expect(device).toMatch(/HttpOnly/);
      expect(device).toMatch(/Secure/);
      expect(device).toMatch(/SameSite=Strict/);
      const after = await userRow(account.user.id);
      expect(after.tokenVersion).toBe(account.user.tokenVersion + 1);

      expect(
        code(await login(account.user.email, account.password).expect(401)),
      ).toBe('INVALID_CREDENTIALS');
      await login(account.user.email, newPassword).expect(200);
      expect(
        code(
          await request(server())
            .get('/api/v1/me')
            .set('Authorization', account.authorization)
            .expect(401),
        ),
      ).toBe('UNAUTHORIZED');
      await request(server())
        .post('/api/v1/auth/refresh')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .set('Cookie', account.refreshCookie)
        .expect(401);
    });

    it('재설정한 브라우저의 새 신뢰 기기 쿠키로는 이메일 단위가 막혀도 로그인된다', async () => {
      const account = await registerAndLogin(harness);
      const res = await reset({
        token: await mailedToken(account),
        password: newPassword,
      }).expect(204);
      const device = (res.headers['set-cookie'] as unknown as string[])
        .find((c) => c.startsWith('trusted_device_'))!
        .split(';')[0]!;
      const emailKey = `EMAIL:${new AuthKeys(process.env.JWT_SECRET ?? '').subjectHash(account.user.email)}`;
      // 다른 IP들에서 이 계정을 노려 이메일 단위가 거부 중인 상태
      await harness.db.execute(sql`DELETE FROM login_attempts`);
      await harness.db.insert(s.loginAttempts).values({
        subjectKey: emailKey,
        failedCount: 50,
        windowStartedAt: sql`now()`,
        delayUntil: sql`now() + interval '5 minutes'`,
      });
      expect(
        code(await login(account.user.email, newPassword).expect(429)),
      ).toBe('RATE_LIMITED');
      await login(account.user.email, newPassword, device).expect(200);
    });

    it('쓴 링크, 만료된 링크, 모르는 토큰, 초대 토큰, ACTIVE가 아닌 계정은 400 TOKEN_INVALID', async () => {
      const used = await registerAndLogin(harness);
      const usedToken = await mailedToken(used);
      await reset({ token: usedToken, password: newPassword }).expect(204);

      const expired = await registerAndLogin(harness);
      const expiredToken = await mailedToken(expired);
      await harness.db
        .update(s.userTokens)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(s.userTokens.userId, expired.user.id));

      const disabled = await registerAndLogin(harness);
      const disabledToken = await mailedToken(disabled);
      await harness.db
        .update(s.users)
        .set({ status: 'DISABLED' })
        .where(eq(s.users.id, disabled.user.id));

      const invite = await registerAndLogin(harness);
      const inviteToken = await mailedToken(invite);
      await harness.db
        .update(s.userTokens)
        .set({ purpose: 'INVITE' })
        .where(eq(s.userTokens.userId, invite.user.id));

      for (const token of [
        usedToken,
        expiredToken,
        disabledToken,
        inviteToken,
        'unknown-token',
      ]) {
        const res = await reset({ token, password: newPassword }).expect(400);
        expect(code(res)).toBe('TOKEN_INVALID');
      }
      expect((await userRow(expired.user.id)).passwordHash).toBe(
        expired.user.passwordHash,
      );
    });

    it('같은 링크로 동시에 두 번 바꾸면 하나만 된다', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      const statuses = await Promise.all([
        reset({ token, password: newPassword }).then((r) => r.status),
        reset({ token, password: newPassword }).then((r) => r.status),
      ]);
      expect(statuses.toSorted((x, y) => x - y)).toEqual([204, 400]);
    });

    it('변경이 비활성화를 기다렸다가 비활성화가 먼저 끝나면 400', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      const res = await whileLocked(
        account.user.id,
        () => reset({ token, password: newPassword }).then((r) => r),
        (client) =>
          client.query(
            "UPDATE users SET status = 'DISABLED', token_version = token_version + 1 WHERE id = $1",
            [account.user.id],
          ),
      );
      expect([res.status, code(res)]).toEqual([400, 'TOKEN_INVALID']);
      expect((await userRow(account.user.id)).passwordHash).toBe(
        account.user.passwordHash,
      );
    });
  });

  describe('POST /auth/password-reset 공통', () => {
    it('두 모양을 섞거나, 비밀번호 7자·129자, 빈 본문은 400 VALIDATION_FAILED', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      for (const body of [
        { email: account.user.email, token, password: newPassword },
        { token, password: 'a'.repeat(7) },
        { token, password: 'a'.repeat(129) },
        { token },
        {},
      ]) {
        expect(code(await reset(body).expect(400))).toBe('VALIDATION_FAILED');
      }
      await reset({ token, password: newPassword }).expect(204); // 형식 오류는 토큰을 쓰지 않음
    });

    it('X-Requested-With 헤더가 없으면 요청·변경 모두 403', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      for (const body of [
        { email: account.user.email },
        { token, password: newPassword },
      ]) {
        const res = await request(server())
          .post('/api/v1/auth/password-reset')
          .send(body)
          .expect(403);
        expect(code(res)).toBe('FORBIDDEN');
      }
      expect(mails).toHaveLength(1);
      await reset({ token, password: newPassword }).expect(204);
    });

    it('요청·변경을 합쳐 같은 IP에서 1시간에 11번째는 유효한 링크라도 429, 한도가 풀리면 그 링크로 바꾼다', async () => {
      const account = await registerAndLogin(harness);
      const token = await mailedToken(account);
      for (let i = 1; i < 10; i += 1) {
        await reset({ email: `nobody-${i}@example.invalid` }).expect(202);
      }
      const res = await reset({ token, password: newPassword }).expect(429);
      expect(code(res)).toBe('RATE_LIMITED');
      await harness.db.execute(sql`DELETE FROM rate_limit_counters`); // 창이 지난 것과 같다
      await reset({ token, password: newPassword }).expect(204);
    });
  });

  describe('PATCH /me', () => {
    it('이름·연락처를 앞뒤 공백 없이 바꾸고 GET /me와 같은 형식으로 돌려준다', async () => {
      const account = await registerAndLogin(harness);
      const res = await patchMe(account, {
        name: '  홍길동 ',
        phone: ' 010-1234-5678 ',
      }).expect(200);
      expect(meResponseSchema.parse(res.body)).toEqual({
        publicId: account.user.publicId,
        email: account.user.email,
        role: 'CUSTOMER',
        name: '홍길동',
        phone: '010-1234-5678',
      });
      const me = await request(server())
        .get('/api/v1/me')
        .set('Authorization', account.authorization)
        .expect(200);
      expect(me.body).toEqual(res.body);
    });

    it('보낸 항목만 바꾸고, 이름 · 연락처는 비울 수 없다 (2차 QA 24)', async () => {
      const account = await registerAndLogin(harness);
      await patchMe(account, { name: '이름', phone: '02-123-4567' }).expect(
        200,
      );
      const res = await patchMe(account, { phone: '010-9876-5432' }).expect(
        200,
      );
      expect(res.body).toMatchObject({ name: '이름', phone: '010-9876-5432' });
      for (const body of [{ name: null }, { phone: null }, { phone: ' ' }]) {
        expect(code(await patchMe(account, body).expect(400))).toBe(
          'VALIDATION_FAILED',
        );
      }
      expect(await userRow(account.user.id)).toMatchObject({
        name: '이름',
        phone: '010-9876-5432',
      });
    });

    it('운영자·관리자도 바꿀 수 있다', async () => {
      for (const role of ['OPERATOR', 'ADMIN'] as const) {
        const account = await registerAndLogin(harness, role);
        const res = await patchMe(account, { name: role }).expect(200);
        expect(res.body).toMatchObject({ name: role, role });
      }
    });

    it('빈 본문, 이메일·역할 같은 다른 항목, 빈 문자열·101자 이름은 400', async () => {
      const account = await registerAndLogin(harness);
      for (const body of [
        {},
        { email: 'other@example.invalid' },
        { name: '이름', role: 'ADMIN' },
        { name: '   ' },
        { name: 'a'.repeat(101) },
        { phone: '1'.repeat(31) },
        // 주문 받는 분 연락처와 같은 형식만 받는다 (2차 QA 24)
        { phone: '010' },
        { phone: '01-123-4567' },
      ]) {
        expect(code(await patchMe(account, body).expect(400))).toBe(
          'VALIDATION_FAILED',
        );
      }
      const row = await userRow(account.user.id);
      expect([row.email, row.role, row.name]).toEqual([
        account.user.email,
        'CUSTOMER',
        account.user.name,
      ]);
    });

    it('토큰이 없으면 401 LOGIN_REQUIRED', async () => {
      const res = await request(server())
        .patch('/api/v1/me')
        .send({ name: '이름' })
        .expect(401);
      expect(code(res)).toBe('LOGIN_REQUIRED');
    });

    it('탈퇴가 먼저 끝나면 기다렸던 수정은 401이고 아무것도 바꾸지 않는다', async () => {
      const account = await registerAndLogin(harness);
      const res = await whileLocked(
        account.user.id,
        () => patchMe(account, { name: '늦은 수정' }).then((r) => r),
        (client) =>
          client.query(
            'UPDATE users SET deleted_at = now(), name = NULL, token_version = token_version + 1 WHERE id = $1',
            [account.user.id],
          ),
      );
      expect([res.status, code(res)]).toEqual([401, 'UNAUTHORIZED']);
      expect((await userRow(account.user.id)).name).toBeNull();
    });
  });
});
