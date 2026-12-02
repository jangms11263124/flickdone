import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { z } from 'zod';
import { AuthKeys } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import type { ErrorBody } from '../src/common/api-error';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { createOrderFixture } from './support/order-creation.fixture';
import {
  AGREEMENTS,
  SIGNUP_PROFILE,
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/**
 * -191 회원 탈퇴 동작표 (docs/api.md DELETE /me, docs/erd.md 5.11).
 * 주문은 실제 구매 API로 만들고, 상태·견적·알림은 행을 직접 바꿔 준비한다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('회원 탈퇴 (e2e)', () => {
  let harness: OrderAuthHarness;
  let sequence = 0;

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
    await harness.db.execute(sql`DELETE FROM login_attempts`);
  });

  const server = () => harness.app.getHttpServer();
  const withdraw = (login: OrderLogin, password = login.password) =>
    request(server())
      .delete('/api/v1/me')
      .set('Authorization', login.authorization)
      .send({ password });
  const code = (res: request.Response) => (res.body as ErrorBody).error.code;
  const userRow = async (id: string) =>
    (await harness.db.select().from(s.users).where(eq(s.users.id, id)))[0]!;

  /** 실제 구매 API로 만든 주문. 상태·결제는 행을 바꿔 맞춘다 */
  async function order(
    login: OrderLogin,
    patch: Partial<typeof s.orders.$inferInsert> = {},
  ) {
    const fixture = await createOrderFixture(harness.db, { owner: login.user });
    const res = await request(server())
      .post('/api/v1/orders')
      .set('Authorization', login.authorization)
      .set('Idempotency-Key', randomUUID())
      .send(fixture.command)
      .expect(201);
    const orderNo = (res.body as { orderNo: string }).orderNo;
    const [row] = Object.keys(patch).length
      ? await harness.db
          .update(s.orders)
          .set(patch)
          .where(eq(s.orders.orderNo, orderNo))
          .returning()
      : await harness.db
          .select()
          .from(s.orders)
          .where(eq(s.orders.orderNo, orderNo));
    return { ...fixture, order: row! };
  }

  /** 주문되지 않은 견적: 고객이 쓴 글이 모두 들어 있다 */
  async function draft(
    login: OrderLogin,
    patch: Partial<typeof s.quotes.$inferInsert> = {},
  ) {
    sequence += 1;
    const id = uuidv7();
    await harness.db.insert(s.quotes).values({
      id,
      quoteNo: `Q-W${Date.now() % 1e6}-${sequence}`,
      customerId: login.user.id,
      status: 'DRAFT',
      requestText: '홍길동 010-1234-5678 회색으로',
      customerNote: '빨리 부탁',
      ...patch,
    });
    await harness.db.insert(s.aiCallLogs).values({
      id: uuidv7(),
      kind: 'INTERPRET',
      quoteId: id,
      inputText: '회색 PLA 3개',
      rawOutput: '{"materialCode":"GREY"}',
      result: { questions: [] },
      model: 'qwen',
    });
    return id;
  }

  async function file(
    login: OrderLogin,
    patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await harness.db.insert(s.uploadedFiles).values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ownerId: login.user.id,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'part.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    });
    return id;
  }
  const fileRow = async (id: string) =>
    (
      await harness.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, id))
    )[0]!;

  async function notification(
    login: OrderLogin,
    status: (typeof s.notificationStatus.enumValues)[number],
  ) {
    const id = uuidv7();
    await harness.db.insert(s.notifications).values({
      id,
      userId: login.user.id,
      template: 'ORDER_RECEIVED',
      recipientEmail: login.user.email,
      dedupeKey: `withdraw-${id}`,
      status,
    });
    return id;
  }

  it('1·2·8·9: 익명화·토큰 폐기·주문 안 된 견적과 파일 정리·알림 취소, 주문 기록은 유지하고 같은 이메일로 다시 가입', async () => {
    const login = await registerAndLogin(harness);
    const agreedAt = new Date('2026-11-01T00:00:00.000Z');
    const ordered = await order(login, {
      status: 'SHIPPED',
      paymentStatus: 'PAID',
      recipientName: '홍길동',
      recipientPhone: '01012345678',
      shippingPostalCode: '06236',
      shippingAddress1: '서울 강남구 테헤란로 212',
      shippingAddress2: '12층',
      shippingNote: '문 앞',
      shippingPrivacyAgreedAt: agreedAt,
    });
    const orderedFile = ordered.files[0]!.id;
    const currentSpec = await file(login, { kind: 'SPEC_DOC', format: 'PDF' });
    const replacedSpec = await file(login, { kind: 'SPEC_DOC', format: 'PDF' });
    await harness.db
      .update(s.quotes)
      .set({ specFileId: currentSpec, requestText: '주문 기록 원문' })
      .where(eq(s.quotes.id, ordered.quote.id));
    const open = await draft(login);
    const loose = await file(login);
    // 거절·1시간 정리로 이미 지운 파일도 이름은 비운다
    const removedAt = new Date('2026-01-02T03:04:05.000Z');
    const removed = await file(login, { deletedAt: removedAt });
    const sending = await notification(login, 'SENDING');
    const [reset] = await harness.db
      .insert(s.userTokens)
      .values({
        id: uuidv7(),
        userId: login.user.id,
        purpose: 'PASSWORD_RESET',
        tokenHash: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    const pending = await notification(login, 'PENDING');
    const sent = await notification(login, 'SENT');
    // 메일에 붙인 PDF 저장본 (받는 분 이름이 들어 있다, S15P31D110-362)
    await harness.db.insert(s.notificationDocuments).values(
      [sent, sending].map((notificationId) => ({
        notificationId,
        fileName: 'order.pdf',
        content: Buffer.from('%PDF-'),
      })),
    );

    const res = await withdraw(login).expect(204);
    // 로그아웃과 같은 경로·속성으로 지운다
    const cookie = res.headers['set-cookie']?.[0] ?? '';
    expect(cookie).toMatch(/^refresh_token=;/);
    expect(cookie).toContain('Path=/api/v1/auth');
    expect(cookie).toContain('Expires=Thu, 01 Jan 1970');

    const user = await userRow(login.user.id);
    expect(user).toMatchObject({
      email: `deleted+${login.user.publicId}@withdrawn.invalid`,
      name: null,
      phone: null,
      passwordHash: null,
      tokenVersion: login.user.tokenVersion + 1,
    });
    expect(user.deletedAt).not.toBeNull();
    // 주문의 받는 분·배송지도 지우고 동의 시각만 남긴다 (S15P31D110-287)
    const [shipped] = await harness.db
      .select()
      .from(s.orders)
      .where(eq(s.orders.id, ordered.order.id));
    expect(shipped).toMatchObject({
      recipientName: null,
      recipientPhone: null,
      shippingPostalCode: null,
      shippingAddress1: null,
      shippingAddress2: null,
      shippingNote: null,
      shippingPrivacyAgreedAt: agreedAt,
      status: 'SHIPPED',
    });
    const families = await harness.db
      .select({ revokedAt: s.refreshFamilies.revokedAt })
      .from(s.refreshFamilies)
      .where(eq(s.refreshFamilies.userId, login.user.id));
    expect(families.length).toBeGreaterThan(0);
    expect(families.every((f) => f.revokedAt)).toBe(true);

    // 주문 기록: 주문된 견적의 글·현재 사양서·주문 품목 파일은 그대로
    const [kept] = await harness.db
      .select({ requestText: s.quotes.requestText })
      .from(s.quotes)
      .where(eq(s.quotes.id, ordered.quote.id));
    expect(kept?.requestText).toBe('주문 기록 원문');
    for (const id of [orderedFile, currentSpec])
      expect(await fileRow(id)).toMatchObject({ deletedAt: null });
    expect((await fileRow(orderedFile)).originalName).not.toBeNull();
    // 주문되지 않은 것: 글을 비우고 파일은 원본 삭제·이름 비움
    const [cleared] = await harness.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.id, open));
    expect(cleared).toMatchObject({ requestText: null, customerNote: null });
    const [log] = await harness.db
      .select()
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, open));
    expect(log).toMatchObject({
      inputText: null,
      rawOutput: null,
      result: null,
    });
    expect(await fileRow(removed)).toMatchObject({
      deletedAt: removedAt,
      originalName: null,
    });
    const [token] = await harness.db
      .select()
      .from(s.userTokens)
      .where(eq(s.userTokens.id, reset!.id));
    expect(token?.revokedAt).not.toBeNull();
    for (const id of [loose, replacedSpec]) {
      const row = await fileRow(id);
      expect(row.deletedAt).not.toBeNull();
      expect(row.originalName).toBeNull();
    }
    // 알림: 보내지 않은 것은 취소, 받는 주소는 모두 익명
    const rows = await harness.db
      .select()
      .from(s.notifications)
      .where(inArray(s.notifications.id, [pending, sending, sent]));
    expect(
      Object.fromEntries(rows.map((n) => [n.id, [n.status, n.recipientEmail]])),
    ).toEqual({
      [pending]: ['CANCELLED', user.email],
      [sending]: ['CANCELLED', user.email],
      [sent]: ['SENT', user.email],
    });
    expect(
      await harness.db
        .select()
        .from(s.notificationDocuments)
        .where(
          inArray(s.notificationDocuments.notificationId, [sent, sending]),
        ),
    ).toEqual([]);
    const keys = await harness.db
      .select()
      .from(s.idempotencyKeys)
      .where(eq(s.idempotencyKeys.scopeId, login.user.id));
    expect(keys).toEqual([]);

    // 8: 같은 토큰·refresh·로그인 모두 거부
    await request(server())
      .get('/api/v1/me')
      .set('Authorization', login.authorization)
      .expect(401);
    await request(server())
      .post('/api/v1/auth/refresh')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .set('Cookie', login.refreshCookie)
      .expect(401);
    await request(server())
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({ email: login.user.email, password: login.password })
      .expect(401);
    // 9: 같은 이메일로 다시 가입
    await request(server())
      .post('/api/v1/auth/signup')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .send({
        email: login.user.email,
        password: login.password,
        ...SIGNUP_PROFILE,
        agreements: AGREEMENTS,
      })
      .expect(201);
    // 10: 약관 동의 기록은 탈퇴한 회원에게 그대로 남는다 (ERD 5.13)
    const consents = await harness.db
      .select({ kind: s.userConsents.kind })
      .from(s.userConsents)
      .where(eq(s.userConsents.userId, login.user.id));
    expect(consents).toHaveLength(2);
  });

  it('3: 비밀번호가 틀리면 401이고 로그인 실패로 센다. 아무것도 바뀌지 않는다', async () => {
    const login = await registerAndLogin(harness);
    await harness.db.execute(sql`DELETE FROM login_attempts`);
    const res = await withdraw(login, 'wrong-password-123').expect(401);
    expect(code(res)).toBe('INVALID_CREDENTIALS');
    const attempts = await harness.db.select().from(s.loginAttempts);
    // IP·이메일+IP·이메일 단위
    expect(attempts.map((a) => a.failedCount)).toEqual([1, 1, 1]);
    expect(await userRow(login.user.id)).toMatchObject({
      email: login.user.email,
      deletedAt: null,
    });
    // 맞는 비밀번호는 이번 시도만 되돌린다(로그인과 같음): 이메일+IP는 지우고, 앞서 틀린 1회는 IP·이메일에 남는다
    await withdraw(login).expect(204);
    const after = await harness.db.select().from(s.loginAttempts);
    expect(after.map((a) => a.failedCount)).toEqual([1, 1]);
  });

  it('4: 로그인 실패 제한에 걸려 있으면 비밀번호를 보기 전에 429', async () => {
    const login = await registerAndLogin(harness);
    await harness.db.execute(sql`DELETE FROM login_attempts`);
    const emailKey = `EMAIL:${harness.app.get(AuthKeys).subjectHash(login.user.email)}`;
    await harness.db.insert(s.loginAttempts).values({
      subjectKey: emailKey,
      failedCount: 10,
      windowStartedAt: new Date(),
      delayUntil: new Date(Date.now() + 60_000),
    });
    const res = await withdraw(login).expect(429);
    expect(code(res)).toBe('RATE_LIMITED');
    expect(await userRow(login.user.id)).toMatchObject({ deletedAt: null });
  });

  it('5·6·7: 진행 중 주문 → 환불 대기 → 검토 중 견적 순서로 409, 비밀번호가 틀리면 409보다 401이 먼저', async () => {
    const login = await registerAndLogin(harness);
    const { order: placed } = await order(login);
    const inReview = await draft(login, { status: 'IN_REVIEW' });
    const reasonOf = async () => {
      const res = await withdraw(login).expect(409);
      expect(code(res)).toBe('ACCOUNT_HAS_ACTIVE_ITEMS');
      return (res.body as ErrorBody).error.details;
    };

    await withdraw(login, 'wrong-password-123').expect(401);
    expect(await reasonOf()).toEqual({ reason: 'ORDER_IN_PROGRESS' });
    await harness.db
      .update(s.orders)
      .set({ status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' })
      .where(eq(s.orders.id, placed.id));
    expect(await reasonOf()).toEqual({ reason: 'REFUND_PENDING' });
    await harness.db
      .update(s.orders)
      .set({ paymentStatus: 'REFUNDED' })
      .where(eq(s.orders.id, placed.id));
    expect(await reasonOf()).toEqual({ reason: 'QUOTE_IN_REVIEW' });
    expect(await userRow(login.user.id)).toMatchObject({ deletedAt: null });

    await harness.db
      .update(s.quotes)
      .set({ status: 'REJECTED' })
      .where(eq(s.quotes.id, inReview));
    await withdraw(login).expect(204);
  });

  it('10: 운영자·관리자는 403, 본문이 없으면 400', async () => {
    for (const role of ['OPERATOR', 'ADMIN'] as const) {
      const staff = await registerAndLogin(harness, role);
      expect(code(await withdraw(staff).expect(403))).toBe('FORBIDDEN');
      expect(await userRow(staff.user.id)).toMatchObject({ deletedAt: null });
    }
    const login = await registerAndLogin(harness);
    const res = await request(server())
      .delete('/api/v1/me')
      .set('Authorization', login.authorization)
      .send({})
      .expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
  });

  it('11: 진행 중인 쓰기가 회원 행을 잡고 있으면 끝나기를 기다리고, 탈퇴 뒤의 쓰기는 401', async () => {
    const login = await registerAndLogin(harness);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const writer = harness.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM users WHERE id = ${login.user.id} FOR SHARE`,
      );
      await held;
    });
    const pendingWithdraw = withdraw(login).then((r) => r.status);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await userRow(login.user.id)).toMatchObject({ deletedAt: null });
    release();
    await writer;
    expect(await pendingWithdraw).toBe(204);

    await request(server())
      .post('/api/v1/quotes')
      .set('Authorization', login.authorization)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(401);
  });

  /** 시험 연결이 권고 잠금 `key`를 쥔 동안, 그 잠금을 기다리는 트리거가 있는 문장은 멈춘다. 돌려준 함수로 푼다 */
  async function hold(key: number) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => (locked = resolve));
    const holder = harness.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${key})`);
      locked();
      await released;
    });
    await ready;
    return () => {
      release();
      return holder;
    };
  }
  /** 잠금을 기다리는 요청 수. `rowOnly`면 권고 잠금(시험이 멈춘 것)은 빼고 행 잠금 대기만. `stop()`이 참이 되면 그만 기다린다 */
  async function waitForLockWaits(
    count: number,
    rowOnly = false,
    stop = () => false,
  ) {
    for (let waited = 0; waited <= 5000; waited += 20) {
      if (stop()) return;
      const { rows } = await harness.db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND (${rowOnly} = false OR wait_event <> 'advisory')`);
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('요청이 잠금을 기다리지 않음');
  }

  it('12: refresh 교체와 탈퇴가 엇갈려도 교착으로 500이 되지 않고, 탈퇴 뒤에는 새로 받은 refresh도 401', async () => {
    const login = await registerAndLogin(harness);
    // 교착이 나는 순서를 만든다: refresh가 묶음을 잠근 뒤 회원 행을 먼저 기다리고(→ PostgreSQL이 중단할 쪽), 탈퇴가 회원 행을 잠근 뒤 묶음을 기다린다
    const [refreshKey, withdrawKey] = [91_001, 91_002];
    const setup = [
      `CREATE FUNCTION withdraw_race_wait() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN PERFORM pg_advisory_xact_lock_shared(TG_ARGV[0]::bigint); RETURN NEW; END $$`,
      `CREATE TRIGGER withdraw_race_refresh BEFORE INSERT ON refresh_tokens
       FOR EACH ROW EXECUTE FUNCTION withdraw_race_wait('${refreshKey}')`,
      `CREATE TRIGGER withdraw_race_withdraw BEFORE UPDATE ON users
       FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
       EXECUTE FUNCTION withdraw_race_wait('${withdrawKey}')`,
    ];
    for (const statement of setup) await harness.db.execute(sql.raw(statement));
    const releaseRefresh = await hold(refreshKey);
    const releaseWithdraw = await hold(withdrawKey);
    try {
      let refreshDone = false;
      const refreshing = request(server())
        .post('/api/v1/auth/refresh')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .set('Cookie', login.refreshCookie)
        .then((r) => {
          refreshDone = true;
          return r;
        });
      await waitForLockWaits(1); // 묶음을 잠그고 새 토큰 직전에서 멈춤
      const withdrawing = withdraw(login).then((r) => r);
      await waitForLockWaits(2); // 회원 행을 잠그고 익명화 직전에서 멈춤(고친 뒤에는 refresh의 회원 잠금 뒤에서 기다림)
      await releaseRefresh();
      // 고치기 전: refresh가 새 토큰의 회원 FK 확인에서 기다린다. 고친 뒤: refresh가 그대로 끝난다
      await waitForLockWaits(1, true, () => refreshDone);
      await releaseWithdraw();

      const [refreshed, withdrawn] = await Promise.all([
        refreshing,
        withdrawing,
      ]);
      expect(refreshed.status).not.toBe(500);
      expect([200, 401]).toContain(refreshed.status);
      expect(withdrawn.status).toBe(204);
      const cookie = z
        .array(z.string())
        .optional()
        .parse(refreshed.headers['set-cookie'])
        ?.find((c) => c.startsWith('refresh_token='))
        ?.split(';')[0];
      if (cookie)
        await request(server())
          .post('/api/v1/auth/refresh')
          .set(CSRF_HEADER, 'XMLHttpRequest')
          .set('Cookie', cookie)
          .expect(401);
    } finally {
      await releaseRefresh();
      await releaseWithdraw();
      for (const statement of [
        'DROP TRIGGER withdraw_race_refresh ON refresh_tokens',
        'DROP TRIGGER withdraw_race_withdraw ON users',
        'DROP FUNCTION withdraw_race_wait()',
      ])
        await harness.db.execute(sql.raw(statement));
    }
  }, 30_000);

  it('13: 탈퇴용 익명 주소 영역은 가입할 수 없어 탈퇴가 이메일 충돌로 실패하지 않는다', async () => {
    const login = await registerAndLogin(harness);
    const anonymous = `deleted+${login.user.publicId}@withdrawn.invalid`;
    for (const email of [anonymous, anonymous.toUpperCase()]) {
      const res = await request(server())
        .post('/api/v1/auth/signup')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ email, password: login.password, agreements: AGREEMENTS })
        .expect(400);
      expect(code(res)).toBe('VALIDATION_FAILED');
    }
    await withdraw(login).expect(204);
    expect(await userRow(login.user.id)).toMatchObject({ email: anonymous });
  });

  it('14: 예약 전에 같은 익명 주소로 가입한 계정이 있어도 탈퇴는 다른 익명 주소로 끝난다', async () => {
    const login = await registerAndLogin(harness);
    const anonymous = `deleted+${login.user.publicId}@withdrawn.invalid`;
    const squatter = await registerAndLogin(harness);
    // 예약 전에 가입해 둔 계정을 흉내 낸다 (지금은 가입·초대가 400)
    await harness.db
      .update(s.users)
      .set({ email: anonymous })
      .where(eq(s.users.id, squatter.user.id));

    await withdraw(login).expect(204);
    const { email } = await userRow(login.user.id);
    expect(email.startsWith(`deleted+${login.user.publicId}.`)).toBe(true);
    expect(email).toMatch(/^deleted\+\w+\.[0-9a-f]{12}@withdrawn\.invalid$/);
    expect(await userRow(squatter.user.id)).toMatchObject({
      email: anonymous,
      deletedAt: null,
    });
  });
});
