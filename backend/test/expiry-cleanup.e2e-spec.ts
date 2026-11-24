import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { sha256Hex } from '../src/auth/auth-crypto';
import { RateLimitService } from '../src/auth/rate-limit.service';
import { RecordCleanup } from '../src/auth/record-cleanup';
import type { ApiError } from '../src/common/api-error';
import {
  IdempotencyService,
  requestHash,
  type IdempotentRequest,
} from '../src/common/idempotency.service';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { QuoteExpiry } from '../src/quotes/quote-expiry';
import { quotedPastExpiry } from '../src/quotes/quote-expiry-rule';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { byCodeUnit } from './support/compare';

/**
 * -188 동작표: 견적 만료 작업 (docs/erd.md 4.17)·기한 지난 기록 정리 (1.6·5.6·7.3).
 * 타이머 대신 runOnce를 직접 부르고, 시간은 행의 시각을 과거로 옮겨 흉내 낸다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const ago = (spec: string): SQL => sql`now() - ${spec}::interval`;
const later = (spec: string): SQL => sql`now() + ${spec}::interval`;
type QuoteStatus = (typeof s.quotes.$inferSelect)['status'];

describeIfDb('견적 만료·기록 정리 작업 (e2e)', () => {
  let harness: OrderAuthHarness;
  let expiry: QuoteExpiry;
  let cleanup: RecordCleanup;
  let guestSessionId: string;
  let listener: PoolClient;
  let notified: string[] = [];

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
    expiry = harness.app.get(QuoteExpiry);
    cleanup = harness.app.get(RecordCleanup);
    const [session] = await harness.db
      .insert(s.guestSessions)
      .values({
        id: uuidv7(),
        tokenHash: sha256Hex(randomBytes(32).toString('base64url')),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    guestSessionId = session!.id;
    listener = await harness.db.$client.connect();
    listener.on('notification', (message) => {
      if (message.channel === 'quote_events')
        notified.push(message.payload ?? '');
    });
    await listener.query('LISTEN quote_events');
  }, 60_000);
  afterAll(async () => {
    listener?.release();
    await harness?.close();
  });
  beforeEach(async () => {
    await received();
    notified = [];
  });

  /** 이 문장 전에 커밋된 알림은 이 왕복이 끝나기 전에 도착한다 */
  async function received(): Promise<string[]> {
    await listener.query('SELECT 1');
    return [...notified].sort(byCodeUnit);
  }

  /** 견적 행만 만든다 (만료 작업은 상태·기한만 본다) */
  async function quote(status: QuoteStatus, expiresAt: SQL | null) {
    const [row] = await harness.db
      .insert(s.quotes)
      .values({
        id: uuidv7(),
        quoteNo: `Q-T${randomBytes(6).toString('hex')}`,
        guestSessionId,
        status,
        expiresAt,
        updatedAt: sql`now() - interval '1 day'`,
      })
      .returning();
    return row!;
  }

  async function quoteRow(id: string) {
    const [row] = await harness.db
      .select()
      .from(s.quotes)
      .where(eq(s.quotes.id, id));
    return row!;
  }

  describe('견적 만료', () => {
    it('1·2·3·4: 기한이 지났거나 없는 QUOTED만 EXPIRED로 바꾸고 견적마다 신호, 그 밖은 기한이 지났어도 그대로', async () => {
      const past = await quote('QUOTED', ago('1 second'));
      const none = await quote('QUOTED', null);
      const future = await quote('QUOTED', later('1 hour'));
      const others = await Promise.all(
        (['DRAFT', 'IN_REVIEW', 'ACCEPTED', 'REJECTED'] as const).map((st) =>
          quote(st, ago('1 day')),
        ),
      );

      expect(await expiry.runOnce()).toBe(2);
      for (const q of [past, none]) {
        const row = await quoteRow(q.id);
        expect(row.status).toBe('EXPIRED');
        expect(row.updatedAt.getTime()).toBeGreaterThan(q.updatedAt.getTime());
      }
      for (const q of [future, ...others])
        expect(await quoteRow(q.id)).toEqual(q);
      expect(await received()).toEqual(
        [past.quoteNo, none.quoteNo].sort(byCodeUnit),
      );

      expect(await expiry.runOnce()).toBe(0);
      expect(await received()).toEqual(
        [past.quoteNo, none.quoteNo].sort(byCodeUnit),
      );
    });

    it('5: 다른 요청이 잠근 견적은 건너뛰고 다음 회차에 만료한다', async () => {
      const locked = await quote('QUOTED', ago('1 second'));
      await harness.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT id FROM quotes WHERE id = ${locked.id} FOR UPDATE`,
        );
        expect(await expiry.runOnce()).toBe(0);
      });
      expect((await quoteRow(locked.id)).status).toBe('QUOTED');
      expect(await received()).toEqual([]);
      expect(await expiry.runOnce()).toBe(1);
      expect((await quoteRow(locked.id)).status).toBe('EXPIRED');
      expect(await received()).toEqual([locked.quoteNo]);
    });

    it('6: 두 번 동시에 돌아도 같은 견적은 한 번만 만료하고 신호도 한 번', async () => {
      const quotes = await Promise.all([
        quote('QUOTED', ago('1 minute')),
        quote('QUOTED', ago('2 minutes')),
      ]);
      const counts = await Promise.all([expiry.runOnce(), expiry.runOnce()]);
      expect(counts[0] + counts[1]).toBe(2);
      expect(await received()).toEqual(quotes.map((q) => q.quoteNo).sort());
    });

    it('만료 조건 SQL은 NOT 옆에 끼워도 뜻이 같다 (괄호가 빠지면 기한이 남은 DRAFT가 false로 바뀜)', async () => {
      const draft = await quote('DRAFT', later('1 day'));
      const { rows } = await harness.db.execute<{ live: boolean }>(
        sql`SELECT NOT ${quotedPastExpiry} AS live FROM quotes WHERE id = ${draft.id}`,
      );
      expect(rows[0]?.live).toBe(true);
    });
  });

  describe('기록 정리', () => {
    const rateLimit = (key: string, windowStartedAt: SQL) =>
      harness.db
        .insert(s.rateLimitCounters)
        .values({ counterKey: key, windowStartedAt, count: 3 });
    const loginAttempt = (
      key: string,
      windowStartedAt: SQL,
      delayUntil: SQL | null,
    ) =>
      harness.db.insert(s.loginAttempts).values({
        subjectKey: key,
        failedCount: 5,
        windowStartedAt,
        delayUntil,
      });
    /** inProgressUntil이 있으면 그때까지 점유한 처리 중 키. 해시를 안 주면 idemRequest와 다른 요청의 키 */
    const idempotencyKey = (
      key: string,
      expiresAt: SQL,
      inProgressUntil?: SQL,
      hash = 'a'.repeat(64),
    ) =>
      harness.db.insert(s.idempotencyKeys).values({
        scopeType: 'GUEST',
        scopeId: guestSessionId,
        key,
        requestHash: hash,
        status: inProgressUntil ? 'IN_PROGRESS' : 'COMPLETED',
        ownerToken: randomUUID(),
        lockedUntil: inProgressUntil ?? ago('1 day'),
        responseStatus: 201,
        responseBody: {},
        expiresAt,
      });
    const remaining = async () => ({
      rateLimits: (
        await harness.db
          .select({ key: s.rateLimitCounters.counterKey })
          .from(s.rateLimitCounters)
      )
        .map((r) => r.key)
        .sort(),
      loginAttempts: (
        await harness.db
          .select({ key: s.loginAttempts.subjectKey })
          .from(s.loginAttempts)
      )
        .map((r) => r.key)
        .sort(),
      idempotencyKeys: (
        await harness.db
          .select({ key: s.idempotencyKeys.key })
          .from(s.idempotencyKeys)
      )
        .map((r) => r.key)
        .sort(),
    });

    const idemRequest = (key: string): IdempotentRequest => ({
      scope: { type: 'GUEST', id: guestSessionId },
      key,
      required: true,
      method: 'POST',
      path: '/test',
      body: {},
    });
    const done = () => Promise.resolve({ status: 201, body: {} });
    const codeOf = (p: Promise<unknown>) =>
      p.then(
        () => 'NO_ERROR',
        (error: unknown) => (error as ApiError).code,
      );

    beforeEach(() =>
      harness.db.execute(sql`
        DELETE FROM rate_limit_counters; DELETE FROM login_attempts; DELETE FROM idempotency_keys`),
    );

    it('7·8·9: 가장 긴 창(1일)이 지난 호출 제한, 창과 거부 시간이 다 끝난 로그인 실패, 보관 기한이 지난 멱등성 키(처리 중이면 점유 기한도 지난 것)만 지운다', async () => {
      await rateLimit('rl-old', ago('1 day 1 minute'));
      await rateLimit('rl-day', ago('23 hours'));
      await loginAttempt('la-over', ago('16 minutes'), null);
      await loginAttempt('la-delay-done', ago('16 minutes'), ago('1 minute'));
      await loginAttempt('la-delayed', ago('16 minutes'), later('1 minute'));
      await loginAttempt('la-window', ago('10 minutes'), null);
      await idempotencyKey('ik-expired', ago('1 minute'));
      await idempotencyKey('ik-live', later('1 hour'));
      await idempotencyKey('ik-stuck', ago('1 minute'), ago('1 minute'));
      await idempotencyKey('ik-working', ago('1 minute'), later('1 minute'));

      expect(await cleanup.runOnce()).toEqual({
        rateLimits: 1,
        loginAttempts: 2,
        idempotencyKeys: 2,
        guestSessions: 0,
        emptyGuestSessions: 0,
      });
      expect(await remaining()).toEqual({
        rateLimits: ['rl-day'],
        loginAttempts: ['la-delayed', 'la-window'],
        idempotencyKeys: ['ik-live', 'ik-working'],
      });
    });

    it('10: 세는 중·확인 중이라 잠긴 행은 건너뛰고 다음 회차에 지운다', async () => {
      await rateLimit('rl-old', ago('2 days'));
      await loginAttempt('la-over', ago('1 hour'), null);
      await idempotencyKey('ik-expired', ago('1 hour'));
      await harness.db.transaction(async (tx) => {
        await tx.execute(sql`
          SELECT 1 FROM rate_limit_counters, login_attempts, idempotency_keys FOR UPDATE`);
        expect(await cleanup.runOnce()).toEqual({
          rateLimits: 0,
          loginAttempts: 0,
          idempotencyKeys: 0,
          guestSessions: 0,
          emptyGuestSessions: 0,
        });
      });
      expect(await cleanup.runOnce()).toEqual({
        rateLimits: 1,
        loginAttempts: 1,
        idempotencyKeys: 1,
        guestSessions: 0,
        emptyGuestSessions: 0,
      });
    });

    it('멈춘 요청의 키를 보관 기한 직전에 넘겨받으면 보관 기한을 새로 24시간 잡는다 (저장한 응답이 곧바로 만료되지 않게)', async () => {
      const idem = harness.app.get(IdempotencyService);
      const request = idemRequest('ik-takeover');
      await idempotencyKey(
        'ik-takeover',
        later('1 minute'),
        ago('1 second'),
        requestHash(request.method, request.path, request.body),
      );
      expect(await idem.execute(request, done)).toEqual({
        status: 201,
        body: {},
        replayed: false,
      });
      const [row] = await harness.db
        .select({
          renewed: sql<boolean>`${s.idempotencyKeys.expiresAt} > now() + interval '23 hours'`,
        })
        .from(s.idempotencyKeys)
        .where(eq(s.idempotencyKeys.key, 'ik-takeover'));
      expect(row?.renewed).toBe(true);
    });

    it('보관이 끝난 키(완료·멈춘 처리)는 같은 키 요청을 새로 처리하고, 처리 중인 키는 보관 기한이 지났어도 넘겨주지 않는다', async () => {
      const idem = harness.app.get(IdempotencyService);
      await idempotencyKey('ik-expired', ago('1 minute'));
      await idempotencyKey('ik-stuck', ago('1 minute'), ago('1 minute'));
      await idempotencyKey('ik-working', ago('1 minute'), later('1 minute'));
      for (const key of ['ik-expired', 'ik-stuck']) {
        expect(await idem.execute(idemRequest(key), done)).toEqual({
          status: 201,
          body: {},
          replayed: false,
        });
        // 덮어쓰며 보관 기한도 새로 잡았으므로 다시 보내면 저장된 응답
        expect((await idem.execute(idemRequest(key), done)).replayed).toBe(
          true,
        );
      }
      expect(await codeOf(idem.execute(idemRequest('ik-working'), done))).toBe(
        'IDEMPOTENCY_KEY_REUSED',
      );
    });

    it('어떤 경로로든 처리 도중 보관 기한이 지나도 정리 작업·같은 키 요청이 처리 중인 키를 가져가지 않아 업무가 끝난다', async () => {
      const idem = harness.app.get(IdempotencyService);
      const request = idemRequest('ik-working');
      let sameKey = '';
      const result = await idem.execute(request, async () => {
        await harness.db
          .update(s.idempotencyKeys)
          .set({ expiresAt: ago('1 second') })
          .where(eq(s.idempotencyKeys.key, 'ik-working'));
        await cleanup.runOnce();
        sameKey = await codeOf(idem.execute(request, done));
        return done();
      });
      expect(sameKey).toBe('IDEMPOTENCY_KEY_IN_PROGRESS');
      expect(result).toEqual({ status: 201, body: {}, replayed: false });
    });

    it('11: 호출 제한 창이 1일보다 길면 세지 않고 오류 (정리가 살아 있는 카운터를 지우지 않게)', async () => {
      const rate = harness.app.get(RateLimitService);
      await expect(rate.consume('too-long', 10, 86_401)).rejects.toThrow(
        '호출 제한 창은 86400초 이하여야 합니다',
      );
      await rate.consume('one-day', 10, 86_400);
      expect((await remaining()).rateLimits).toEqual(['one-day']);
    });
  });
});
