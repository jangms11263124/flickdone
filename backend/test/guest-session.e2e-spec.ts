import { randomBytes, randomUUID } from 'node:crypto';
import { count, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { z } from 'zod';
import { sha256Hex } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import { GUEST_COOKIE } from '../src/auth/guest-session';
import { claimResponseSchema } from '../src/auth/guest-session.service';
import type { ErrorBody } from '../src/common/api-error';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

type Owner = { guestSessionId: string } | { ownerId: string };
type Guest = { id: string; cookie: string };

const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;
const setCookies = (res: { headers: unknown }) =>
  z
    .object({ 'set-cookie': z.array(z.string()).optional() })
    .parse(res.headers)
    ['set-cookie']?.filter((c) => c.startsWith(`${GUEST_COOKIE}=`)) ?? [];

describeIfDb('비회원 세션 시작·가져오기 (e2e)', () => {
  let harness: OrderAuthHarness;
  let policyId: string;
  let sequence = 0;

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    const [policy] = await harness.db
      .select({ id: s.pricingPolicies.id })
      .from(s.pricingPolicies)
      .where(eq(s.pricingPolicies.status, 'ACTIVE'));
    policyId = policy!.id;
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(() => harness.db.execute(sql`DELETE FROM rate_limit_counters`));

  const http = () => request(harness.app.getHttpServer());
  const start = (cookie?: string) => {
    const pending = http()
      .post('/api/v1/guest-session')
      .set(CSRF_HEADER, 'XMLHttpRequest');
    return cookie ? pending.set('Cookie', cookie) : pending;
  };
  const claim = (member: OrderLogin, guest: Guest | null, body: unknown) => {
    const pending = http()
      .post('/api/v1/guest-session/claim')
      .set('Authorization', member.authorization)
      .send(body as object); // NOSONAR 단언을 빼면 tsc 오류(unknown은 send 인자가 될 수 없음)
    return guest ? pending.set('Cookie', guest.cookie) : pending;
  };
  const sessionCount = async () =>
    (await harness.db.select({ n: count() }).from(s.guestSessions))[0]!.n;
  const session = async (id: string) =>
    (
      await harness.db
        .select()
        .from(s.guestSessions)
        .where(eq(s.guestSessions.id, id))
    )[0]!;

  /** 실제 API로 세션을 시작하고 쿠키 토큰으로 세션 행을 찾는다 */
  async function guest(): Promise<Guest> {
    const [cookie] = setCookies(await start().expect(204));
    const token = cookie!.split(';')[0]!.slice(GUEST_COOKIE.length + 1);
    const [row] = await harness.db
      .select({ id: s.guestSessions.id })
      .from(s.guestSessions)
      .where(eq(s.guestSessions.tokenHash, sha256Hex(token)));
    return { id: row!.id, cookie: `${GUEST_COOKIE}=${token}` };
  }

  async function file(
    owner: Owner,
    patch: Partial<typeof s.uploadedFiles.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await harness.db.insert(s.uploadedFiles).values({
      id,
      publicId: `fil_${id.slice(0, 18)}`,
      ...owner,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'guest.stl',
      uploadKey: `uploads/${id}`,
      storageKey: `files/${id}`,
      ...patch,
    });
    return id;
  }

  /** 품목(뺀 품목 포함)·리비전 품목·사양서로 파일을 쓰는 견적 */
  async function quote(
    guestSessionId: string,
    options: {
      items?: string[];
      removed?: string[];
      revisionFile?: string;
      specFileId?: string;
      deleted?: boolean;
    } = {},
  ) {
    sequence += 1;
    const quoteNo = `Q-G${Date.now() % 1e6}-${sequence}`;
    const id = uuidv7();
    await harness.db.insert(s.quotes).values({
      id,
      quoteNo,
      guestSessionId,
      status: options.revisionFile ? 'QUOTED' : 'DRAFT',
      currentRevisionNo: options.revisionFile ? 1 : null,
      expiresAt: options.revisionFile
        ? new Date(Date.now() + 14 * 86_400_000)
        : null,
      specFileId: options.specFileId ?? null,
      deletedAt: options.deleted ? new Date() : null,
    });
    const files = [...(options.items ?? []), ...(options.removed ?? [])];
    const itemIds: string[] = [];
    for (const [index, fileId] of files.entries()) {
      const itemId = uuidv7();
      itemIds.push(itemId);
      await harness.db.insert(s.quoteItems).values({
        id: itemId,
        quoteId: id,
        itemNo: index + 1,
        fileId,
        removedAt: index < (options.items ?? []).length ? null : new Date(),
      });
    }
    if (options.revisionFile) {
      const revisionId = uuidv7();
      await harness.db.insert(s.quoteRevisions).values({
        id: revisionId,
        quoteId: id,
        revisionNo: 1,
        pricingPolicyId: policyId,
        machineProfileCode: 'FORM4',
        createdByType: 'CUSTOMER',
        vatRate: '0.1',
      });
      // 확정 뒤 품목 파일을 바꿔 리비전에만 이전 파일이 남은 경우
      await harness.db.insert(s.quoteRevisionItems).values({
        id: uuidv7(),
        quoteRevisionId: revisionId,
        quoteId: id,
        quoteItemId: itemIds[0]!,
        itemNo: 1,
        fileId: options.revisionFile,
        calcStatus: 'COMPUTED',
      });
    }
    return { id, quoteNo };
  }

  const owners = async (table: 'files' | 'quotes', ids: string[]) => {
    const rows =
      table === 'files'
        ? await harness.db
            .select({
              id: s.uploadedFiles.id,
              member: s.uploadedFiles.ownerId,
              guest: s.uploadedFiles.guestSessionId,
            })
            .from(s.uploadedFiles)
            .where(inArray(s.uploadedFiles.id, ids))
        : await harness.db
            .select({
              id: s.quotes.id,
              member: s.quotes.customerId,
              guest: s.quotes.guestSessionId,
            })
            .from(s.quotes)
            .where(inArray(s.quotes.id, ids));
    return Object.fromEntries(
      rows.map((r) => [r.id, r.member ?? `guest:${r.guest}`]),
    );
  };

  describe('POST /guest-session', () => {
    it('쿠키가 없으면 새 세션(30일)과 httpOnly·Secure·SameSite=Strict 쿠키, DB에는 해시만', async () => {
      const res = await start().expect(204);
      const [cookie] = setCookies(res);
      expect(cookie).toMatch(/HttpOnly/);
      expect(cookie).toMatch(/Secure/);
      expect(cookie).toMatch(/SameSite=Strict/);
      expect(cookie).toMatch(/Max-Age=2592000/);
      const token = cookie!.split(';')[0]!.slice(GUEST_COOKIE.length + 1);
      const [row] = await harness.db
        .select()
        .from(s.guestSessions)
        .where(eq(s.guestSessions.tokenHash, sha256Hex(token)));
      expect(row!.tokenHash).not.toBe(token);
      const days = (row!.expiresAt.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThan(30.1);
    });

    it('유효한 쿠키면 새로 만들지 않는다', async () => {
      const mine = await guest();
      const before = await sessionCount();
      expect(setCookies(await start(mine.cookie).expect(204))).toEqual([]);
      expect(await sessionCount()).toBe(before);
    });

    it('만료·닫힘·모르는 쿠키면 새 세션과 새 쿠키', async () => {
      const expired = await guest();
      await harness.db
        .update(s.guestSessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(s.guestSessions.id, expired.id));
      const closed = await guest();
      await harness.db
        .update(s.guestSessions)
        .set({ closedAt: new Date() })
        .where(eq(s.guestSessions.id, closed.id));
      const unknown = `${GUEST_COOKIE}=${randomBytes(32).toString('base64url')}`;
      for (const cookie of [expired.cookie, closed.cookie, unknown]) {
        const before = await sessionCount();
        const [fresh] = setCookies(await start(cookie).expect(204));
        expect(fresh?.split(';')[0]).not.toBe(cookie);
        expect(await sessionCount()).toBe(before + 1);
      }
    });

    it('Authorization이 있으면(틀린 토큰이어도) 아무것도 하지 않는다', async () => {
      const before = await sessionCount();
      for (const authorization of [
        (await registerAndLogin(harness)).authorization,
        'Bearer wrong',
      ]) {
        const res = await http()
          .post('/api/v1/guest-session')
          .set('Authorization', authorization)
          .expect(204);
        expect(setCookies(res)).toEqual([]);
      }
      expect(await sessionCount()).toBe(before);
    });

    it('Authorization도 X-Requested-With도 없으면 403', async () => {
      const res = await http().post('/api/v1/guest-session').expect(403);
      expect(code(res)).toBe('FORBIDDEN');
    });

    it('새 세션은 IP당 1시간 60번까지, 이미 있는 세션은 세지 않는다', async () => {
      const mine = await guest();
      for (let i = 1; i < 60; i++) await start().expect(204);
      const res = await start().expect(429);
      expect(code(res)).toBe('RATE_LIMITED');
      await start(mine.cookie).expect(204);
    });
  });

  describe('POST /guest-session/claim', () => {
    let member: OrderLogin;
    beforeEach(async () => {
      member = await registerAndLogin(harness);
    });

    it('견적과 그 파일(품목·뺀 품목·리비전 품목·사양서)만 옮기고 번호는 그대로, 남은 게 있으면 세션 유지', async () => {
      const g = await guest();
      const owner = { guestSessionId: g.id };
      const [item, removed, revision, other] = [
        await file(owner),
        await file(owner),
        await file(owner),
        await file(owner),
      ];
      const spec = await file(owner, { kind: 'SPEC_DOC', format: 'PDF' });
      const target = await quote(g.id, {
        items: [item],
        removed: [removed],
        revisionFile: revision,
        specFileId: spec,
      });
      const untouched = await quote(g.id, { items: [other] });

      const res = await claim(member, g, { quoteNo: target.quoteNo }).expect(
        200,
      );
      expect(claimResponseSchema.parse(res.body)).toEqual({
        quoteNos: [target.quoteNo],
      });
      expect(setCookies(res)).toEqual([]);
      expect(await owners('files', [item, removed, revision, spec])).toEqual(
        Object.fromEntries(
          [item, removed, revision, spec].map((id) => [id, member.user.id]),
        ),
      );
      expect(await owners('quotes', [target.id, untouched.id])).toEqual({
        [target.id]: member.user.id,
        [untouched.id]: `guest:${g.id}`,
      });
      expect(await owners('files', [other])).toEqual({
        [other]: `guest:${g.id}`,
      });
      const row = await session(g.id);
      expect(row.closedAt).toBeNull();
      expect(row.claimedBy).toBe(member.user.id);

      // 옮긴 뒤: 회원은 보고, 비회원 쿠키로는 404
      const publicId = `fil_${item.slice(0, 18)}`;
      await http()
        .get(`/api/v1/files/${publicId}`)
        .set('Authorization', member.authorization)
        .expect(200);
      await http()
        .get(`/api/v1/files/${publicId}`)
        .set('Cookie', g.cookie)
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .expect(404);
    });

    it('같은 파일을 쓰는 세션의 다른 견적은 끝까지 따라가 함께 옮기고, 버린 견적은 옮기되 응답에서 뺀다', async () => {
      const g = await guest();
      const owner = { guestSessionId: g.id };
      const [shared, chained, alone] = [
        await file(owner),
        await file(owner),
        await file(owner),
      ];
      const first = await quote(g.id, { items: [shared] });
      const second = await quote(g.id, { items: [shared, chained] });
      const third = await quote(g.id, { items: [chained] });
      const discarded = await quote(g.id, { removed: [shared], deleted: true });
      const unrelated = await quote(g.id, { items: [alone] });

      const res = await claim(member, g, { quoteNo: first.quoteNo }).expect(
        200,
      );
      expect(claimResponseSchema.parse(res.body).quoteNos).toEqual(
        [first.quoteNo, second.quoteNo, third.quoteNo].sort((a, b) =>
          a.localeCompare(b, 'en', { numeric: true }),
        ),
      );
      expect(
        await owners('quotes', [
          first.id,
          second.id,
          third.id,
          discarded.id,
          unrelated.id,
        ]),
      ).toEqual({
        [first.id]: member.user.id,
        [second.id]: member.user.id,
        [third.id]: member.user.id,
        [discarded.id]: member.user.id,
        [unrelated.id]: `guest:${g.id}`,
      });
    });

    it('세션에 남은 게 없으면 닫고 쿠키를 지운다 (붙지 않은 사양서·삭제된 파일은 세지 않음)', async () => {
      const g = await guest();
      const owner = { guestSessionId: g.id };
      const target = await quote(g.id, { items: [await file(owner)] });
      await file(owner, { kind: 'SPEC_DOC', format: 'PDF' });
      await file(owner, { deletedAt: new Date(), status: 'INVALID' });

      const res = await claim(member, g, { quoteNo: target.quoteNo }).expect(
        200,
      );
      const [cleared] = setCookies(res);
      expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(await session(g.id)).toMatchObject({
        closedAt: expect.any(Date) as Date,
        claimedBy: member.user.id,
      });
      // 닫힌 세션 쿠키로는 비회원 요청을 못 하고, 세션 시작을 다시 부르면 새 세션
      const upload = await http()
        .post('/api/v1/files/upload-url')
        .set('Cookie', g.cookie)
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ fileName: 'a.stl', sizeBytes: 10, kind: 'MODEL', unit: 'MM' })
        .expect(401);
      expect(code(upload)).toBe('GUEST_SESSION_REQUIRED');
      expect(setCookies(await start(g.cookie).expect(204))).toHaveLength(1);
    });

    it('업로드 중인 파일이 남아 있으면 세션을 닫지 않는다', async () => {
      const g = await guest();
      const owner = { guestSessionId: g.id };
      const target = await quote(g.id, { items: [await file(owner)] });
      await file(owner, {
        kind: 'SPEC_DOC',
        format: 'PDF',
        status: 'UPLOADING',
        storageKey: null,
      });
      await claim(member, g, { quoteNo: target.quoteNo }).expect(200);
      expect((await session(g.id)).closedAt).toBeNull();
    });

    it('버린 견적만 남으면 닫고, 파일 없는 견적도 옮긴다', async () => {
      const g = await guest();
      const empty = await quote(g.id);
      await quote(g.id, { deleted: true });
      const res = await claim(member, g, { quoteNo: empty.quoteNo }).expect(
        200,
      );
      expect(res.body).toEqual({ quoteNos: [empty.quoteNo] });
      expect(await owners('quotes', [empty.id])).toEqual({
        [empty.id]: member.user.id,
      });
      expect((await session(g.id)).closedAt).not.toBeNull();
    });

    it('회원의 진행 중 견적이 50개여도 옮긴다', async () => {
      await harness.db.insert(s.quotes).values(
        Array.from({ length: 50 }, (_, i) => ({
          id: uuidv7(),
          quoteNo: `Q-M${Date.now() % 1e6}-${i}`,
          customerId: member.user.id,
          status: 'DRAFT' as const,
        })),
      );
      const g = await guest();
      const target = await quote(g.id, {
        items: [await file({ guestSessionId: g.id })],
      });
      await claim(member, g, { quoteNo: target.quoteNo }).expect(200);
    });

    it('같은 요청을 다시 보내면(세션이 닫혔어도, 동시에 보내도) 200', async () => {
      const g = await guest();
      const target = await quote(g.id, {
        items: [await file({ guestSessionId: g.id })],
      });
      const both = await Promise.all([
        claim(member, g, { quoteNo: target.quoteNo }),
        claim(member, g, { quoteNo: target.quoteNo }),
      ]);
      for (const res of both)
        expect(res.status === 200 && res.body).toEqual({
          quoteNos: [target.quoteNo],
        });
      expect((await session(g.id)).closedAt).not.toBeNull();
      expect(
        (await claim(member, g, { quoteNo: target.quoteNo }).expect(200)).body,
      ).toEqual({ quoteNos: [target.quoteNo] });
      expect(
        (await claim(member, null, { quoteNo: target.quoteNo }).expect(200))
          .body,
      ).toEqual({ quoteNos: [target.quoteNo] });
    });

    it('옮기는 견적의 진행 중 AI 해석만 포기로 닫고, 끝난 해석과 남는 견적의 해석은 그대로', async () => {
      const g = await guest();
      const owner = { guestSessionId: g.id };
      const target = await quote(g.id, { items: [await file(owner)] });
      const stays = await quote(g.id, { items: [await file(owner)] });
      const log = async (
        quoteId: string,
        round: number,
        error: string | null,
      ) => {
        const id = uuidv7();
        await harness.db.insert(s.aiCallLogs).values({
          id,
          quoteId,
          kind: 'INTERPRET',
          round,
          attemptNo: 1,
          error,
        });
        return id;
      };
      const done = await log(target.id, 1, null);
      const pending = await log(target.id, 2, 'IN_PROGRESS');
      const other = await log(stays.id, 1, 'IN_PROGRESS');

      await claim(member, g, { quoteNo: target.quoteNo }).expect(200);
      const rows = await harness.db
        .select({ id: s.aiCallLogs.id, error: s.aiCallLogs.error })
        .from(s.aiCallLogs)
        .where(inArray(s.aiCallLogs.id, [done, pending, other]));
      expect(Object.fromEntries(rows.map((r) => [r.id, r.error]))).toEqual({
        [done]: null,
        [pending]: 'ABANDONED',
        [other]: 'IN_PROGRESS',
      });
    });

    it('로그인 없으면 401 LOGIN_REQUIRED, 운영자·관리자는 403', async () => {
      const g = await guest();
      const target = await quote(g.id, {
        items: [await file({ guestSessionId: g.id })],
      });
      const anonymous = await http()
        .post('/api/v1/guest-session/claim')
        .set('Cookie', g.cookie)
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ quoteNo: target.quoteNo })
        .expect(401);
      expect(code(anonymous)).toBe('LOGIN_REQUIRED');
      for (const role of ['OPERATOR', 'ADMIN'] as const) {
        const staff = await registerAndLogin(harness, role);
        const res = await claim(staff, g, { quoteNo: target.quoteNo }).expect(
          403,
        );
        expect(code(res)).toBe('FORBIDDEN');
      }
    });

    it('쿠키 없음·모르는 토큰·만료·닫힌 세션은 409 GUEST_SESSION_NOT_CLAIMABLE', async () => {
      const expired = await guest();
      const target = await quote(expired.id, {
        items: [await file({ guestSessionId: expired.id })],
      });
      await harness.db
        .update(s.guestSessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(s.guestSessions.id, expired.id));
      const closed = await guest();
      await harness.db
        .update(s.guestSessions)
        .set({ closedAt: new Date() })
        .where(eq(s.guestSessions.id, closed.id));
      const unknown = {
        id: '',
        cookie: `${GUEST_COOKIE}=${randomBytes(32).toString('base64url')}`,
      };
      for (const g of [null, unknown, expired, closed]) {
        const res = await claim(member, g, {
          quoteNo: target.quoteNo,
        }).expect(409);
        expect(code(res)).toBe('GUEST_SESSION_NOT_CLAIMABLE');
      }
    });

    it('세션에 없는 견적(다른 세션·다른 회원·없는 번호·버린 견적)은 404', async () => {
      const g = await guest();
      const other = await guest();
      const otherQuote = await quote(other.id, {
        items: [await file({ guestSessionId: other.id })],
      });
      const discarded = await quote(g.id, {
        items: [await file({ guestSessionId: g.id })],
        deleted: true,
      });
      const someone = await registerAndLogin(harness);
      const memberQuote = `Q-O${Date.now() % 1e6}`;
      await harness.db.insert(s.quotes).values({
        id: uuidv7(),
        quoteNo: memberQuote,
        customerId: someone.user.id,
      });
      for (const quoteNo of [
        otherQuote.quoteNo,
        discarded.quoteNo,
        memberQuote,
        'Q-NONE',
      ]) {
        const res = await claim(member, g, { quoteNo }).expect(404);
        expect(code(res)).toBe('NOT_FOUND');
      }
      expect(await owners('quotes', [otherQuote.id])).toEqual({
        [otherQuote.id]: `guest:${other.id}`,
      });
    });

    it.each([{}, { quoteNo: 1 }, { quoteNo: '' }, { quoteNo: 'Q', extra: 1 }])(
      '요청 형식이 틀리면 400 (%j)',
      async (body) => {
        const g = await guest();
        const res = await claim(member, g, body).expect(400);
        expect(code(res)).toBe('VALIDATION_FAILED');
      },
    );
  });

  describe('견적 API의 비회원 세션 없음', () => {
    it('로그인도 유효한 세션도 없으면 401 GUEST_SESSION_REQUIRED (파일 API와 같음)', async () => {
      const none = await http()
        .post('/api/v1/quotes')
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .send({ items: [] })
        .expect(401);
      expect(code(none)).toBe('GUEST_SESSION_REQUIRED');
      const expired = await guest();
      await harness.db
        .update(s.guestSessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(s.guestSessions.id, expired.id));
      const res = await http()
        .get('/api/v1/quotes/Q-ANY')
        .set('Cookie', expired.cookie)
        .set(CSRF_HEADER, 'XMLHttpRequest')
        .expect(401);
      expect(code(res)).toBe('GUEST_SESSION_REQUIRED');
    });
  });
});
