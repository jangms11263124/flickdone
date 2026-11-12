import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { sha256Hex } from '../src/auth/auth-crypto';
import { CSRF_HEADER } from '../src/auth/csrf.guard';
import { GUEST_COOKIE } from '../src/auth/guest-session';
import type { ErrorBody } from '../src/common/api-error';
import { uuidv7 } from '../src/common/uuid';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { quoteListResponseSchema } from '../src/quotes/quote.schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

type Actor = { authorization: string } | { cookie: string };
type Owner = { customerId: string } | { guestSessionId: string };
type QuoteStatus = (typeof s.quoteStatus.enumValues)[number];
type Money = { total: number; vat: number };

const FUTURE = new Date(Date.now() + 14 * 86_400_000);

const code = (res: { body: unknown }) => (res.body as ErrorBody).error.code;
const listBody = (res: { body: unknown }) =>
  quoteListResponseSchema.parse(res.body);

describeIfDb('견적 목록 API (e2e)', () => {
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

  const list = (actor: Actor, query = '') => {
    const pending = request(harness.app.getHttpServer()).get(
      `/api/v1/quotes${query}`,
    );
    return 'authorization' in actor
      ? pending.set('Authorization', actor.authorization)
      : pending.set('Cookie', actor.cookie).set(CSRF_HEADER, 'XMLHttpRequest');
  };

  async function member() {
    const login = await registerAndLogin(harness);
    return {
      actor: { authorization: login.authorization },
      owner: { customerId: login.user.id },
      user: login.user,
    };
  }

  /** 비회원 세션. 세션 시작 API가 아직 없어 행을 직접 만든다 (S15P31D110-165) */
  async function guest(expiresAt = new Date(Date.now() + 86_400_000)) {
    const token = randomBytes(32).toString('base64url');
    const [session] = await harness.db
      .insert(s.guestSessions)
      .values({ id: uuidv7(), tokenHash: sha256Hex(token), expiresAt })
      .returning();
    return {
      actor: { cookie: `${GUEST_COOKIE}=${token}` },
      owner: { guestSessionId: session!.id },
    };
  }

  /** 견적 행을 직접 만든다. revision이 있으면 현재 리비전과 합계도 (previous가 있으면 그 앞 리비전도) */
  async function quote(
    owner: Owner,
    options: {
      status?: QuoteStatus;
      items?: number;
      removedItems?: number;
      revision?: Money | null;
      previous?: Money;
      expiresAt?: Date;
      createdAt?: Date;
      quoteNo?: string;
      deleted?: boolean;
    } = {},
  ) {
    const { status = 'DRAFT', items = 1, removedItems = 0 } = options;
    sequence += 1;
    const quoteNo = options.quoteNo ?? `Q-T${Date.now() % 1e6}-${sequence}`;
    const revisions = options.previous
      ? [options.previous, options.revision]
      : [options.revision];
    const fileOwner =
      'customerId' in owner
        ? { ownerId: owner.customerId }
        : { guestSessionId: owner.guestSessionId };
    const fileId = randomUUID();
    await harness.db.insert(s.uploadedFiles).values({
      id: fileId,
      publicId: `fil_${fileId.slice(0, 18)}`,
      ...fileOwner,
      kind: 'MODEL',
      format: 'STL',
      unit: 'MM',
      status: 'UPLOADED',
      originalName: 'list.stl',
      uploadKey: `uploads/${fileId}`,
      storageKey: `files/${fileId}`,
    });
    const quoteId = uuidv7();
    await harness.db.insert(s.quotes).values({
      id: quoteId,
      quoteNo,
      ...owner,
      status,
      currentRevisionNo: options.revision ? revisions.length : null,
      expiresAt: options.revision ? (options.expiresAt ?? FUTURE) : null,
      createdAt: options.createdAt ?? new Date(),
      deletedAt: options.deleted ? new Date() : null,
    });
    for (let index = 0; index < items + removedItems; index++)
      await harness.db.insert(s.quoteItems).values({
        id: uuidv7(),
        quoteId,
        itemNo: index + 1,
        fileId,
        removedAt: index < items ? null : new Date(),
      });
    if (options.revision)
      for (const [index, money] of revisions.entries())
        await harness.db.insert(s.quoteRevisions).values({
          id: uuidv7(),
          quoteId,
          revisionNo: index + 1,
          pricingPolicyId: policyId,
          machineProfileCode: 'FORM4',
          createdByType: 'CUSTOMER',
          vatRate: '0.1',
          totalKrw: money?.total,
          vatKrw: money?.vat,
        });
    return quoteNo;
  }

  it('회원: 본인 견적만 최신 생성순, 버린 견적·남의 견적은 빼고 total은 전체 건수', async () => {
    const me = await member();
    const other = await member();
    const older = await quote(me.owner, {
      createdAt: new Date('2026-10-20T00:00:00Z'),
    });
    // 생성 시각이 같으면 번호 역순
    const sameTime = new Date('2026-10-21T00:00:00Z');
    const first = await quote(me.owner, {
      createdAt: sameTime,
      quoteNo: `Q-TIE${sequence}-A`,
    });
    const second = await quote(me.owner, {
      createdAt: sameTime,
      quoteNo: `Q-TIE${sequence}-B`,
    });
    await quote(me.owner, { deleted: true });
    await quote(other.owner);
    const guestSession = await guest();
    await quote(guestSession.owner);

    const body = listBody(await list(me.actor).expect(200));
    expect(body.items.map((i) => i.quoteNo)).toEqual([second, first, older]);
    expect(body).toMatchObject({ page: 1, size: 20, total: 3 });

    const paged = listBody(await list(me.actor, '?page=2&size=2').expect(200));
    expect(paged.items.map((i) => i.quoteNo)).toEqual([older]);
    expect(paged).toMatchObject({ page: 2, size: 2, total: 3 });
  });

  it('Authorization이 있으면 비회원 쿠키는 무시하고 회원 견적만', async () => {
    const me = await member();
    const session = await guest();
    const mine = await quote(me.owner);
    await quote(session.owner);

    const res = await request(harness.app.getHttpServer())
      .get('/api/v1/quotes')
      .set('Authorization', me.actor.authorization)
      .set('Cookie', session.actor.cookie)
      .expect(200);
    expect(listBody(res).items.map((i) => i.quoteNo)).toEqual([mine]);
  });

  it('비회원: 현재 세션의 견적만', async () => {
    const mine = await guest();
    const other = await guest();
    const quoteNo = await quote(mine.owner);
    await quote(other.owner);
    await quote((await member()).owner);

    const body = listBody(await list(mine.actor).expect(200));
    expect(body.items.map((i) => i.quoteNo)).toEqual([quoteNo]);
    expect(body.total).toBe(1);
  });

  it('status=DRAFT면 DRAFT만, total = 만들던 견적 수', async () => {
    const me = await member();
    await quote(me.owner);
    await quote(me.owner);
    await quote(me.owner, {
      status: 'QUOTED',
      revision: { total: 10000, vat: 1000 },
    });

    const body = listBody(
      await list(me.actor, '?status=DRAFT&size=1').expect(200),
    );
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.status).toBe('DRAFT');
    expect(body.total).toBe(2);
  });

  it('금액은 가격이 확정된 상태만, 차수는 확정 후만, 품목 수는 뺀 품목 제외', async () => {
    const me = await member();
    const revision = { total: 1655600, vat: 165560 };
    const cases: [QuoteStatus, number | null][] = [
      ['QUOTED', 1821160],
      ['ACCEPTED', 1821160],
      ['EXPIRED', 1821160],
      ['IN_REVIEW', null],
      ['REJECTED', null],
    ];
    const numbers = new Map<string, number | null>();
    for (const [status, amount] of cases)
      numbers.set(await quote(me.owner, { status, revision }), amount);
    const draft = await quote(me.owner, { items: 2, removedItems: 1 });

    const items = listBody(await list(me.actor).expect(200)).items;
    for (const [quoteNo, amount] of numbers)
      expect(items.find((i) => i.quoteNo === quoteNo)).toMatchObject({
        revisionNo: 1,
        totalWithVat: amount,
        currency: 'KRW',
        expiresAt: FUTURE.toISOString(),
      });
    expect(items.find((i) => i.quoteNo === draft)).toMatchObject({
      status: 'DRAFT',
      revisionNo: null,
      itemsCount: 2,
      fileNames: ['list.stl', 'list.stl'],
      totalWithVat: null,
      expiresAt: null,
    });
  });

  it('리비전이 여럿이면 현재 리비전의 차수·금액', async () => {
    const me = await member();
    await quote(me.owner, {
      status: 'QUOTED',
      previous: { total: 1000, vat: 100 },
      revision: { total: 2000, vat: 200 },
    });
    expect(listBody(await list(me.actor).expect(200)).items[0]).toMatchObject({
      revisionNo: 2,
      totalWithVat: 2200,
    });
  });

  it('만료 작업 전이어도 기한이 지난 QUOTED는 EXPIRED로 보이고 상태 조건·상세 조회도 그 기준', async () => {
    const me = await member();
    const expired = await quote(me.owner, {
      status: 'QUOTED',
      revision: { total: 10000, vat: 1000 },
      expiresAt: new Date(Date.now() - 1000),
    });
    const valid = await quote(me.owner, {
      status: 'QUOTED',
      revision: { total: 10000, vat: 1000 },
    });

    const all = listBody(await list(me.actor).expect(200)).items;
    expect(all.find((i) => i.quoteNo === expired)).toMatchObject({
      status: 'EXPIRED',
      totalWithVat: 11000,
    });
    const quoted = listBody(await list(me.actor, '?status=QUOTED').expect(200));
    expect(quoted.items.map((i) => i.quoteNo)).toEqual([valid]);
    expect(quoted.total).toBe(1);
    const gone = listBody(await list(me.actor, '?status=EXPIRED').expect(200));
    expect(gone.items.map((i) => i.quoteNo)).toEqual([expired]);
    // 목록에서 상세로 넘어가도 상태가 바뀌지 않는다
    for (const [quoteNo, status] of [
      [expired, 'EXPIRED'],
      [valid, 'QUOTED'],
    ]) {
      const res = await request(harness.app.getHttpServer())
        .get(`/api/v1/quotes/${quoteNo}`)
        .set('Authorization', me.actor.authorization)
        .expect(200);
      expect(res.body).toMatchObject({ quoteNo, status });
    }
  });

  it.each([
    '?status=FOO',
    '?status=DRAFT&status=QUOTED',
    '?size=101',
    '?size=0',
    '?page=0',
    '?page=abc',
    '?page=9007199254740991&size=100',
  ])('잘못된 쿼리 %s → 400', async (query) => {
    const me = await member();
    const res = await list(me.actor, query).expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
  });

  it('운영자·관리자는 403', async () => {
    for (const role of ['OPERATOR', 'ADMIN'] as const) {
      const staff = await registerAndLogin(harness, role);
      const res = await list({ authorization: staff.authorization }).expect(
        403,
      );
      expect(code(res)).toBe('FORBIDDEN');
    }
  });

  it('로그인·비회원 쿠키가 없거나 세션이 만료되면 401, 다시 로그인해야 하는 계정도 401', async () => {
    await request(harness.app.getHttpServer())
      .get('/api/v1/quotes')
      .set(CSRF_HEADER, 'XMLHttpRequest')
      .expect(401);
    const expired = await guest(new Date(Date.now() - 1000));
    expect(code(await list(expired.actor).expect(401))).toBe(
      'GUEST_SESSION_REQUIRED',
    );
    const closed = await guest();
    await harness.db
      .update(s.guestSessions)
      .set({ closedAt: new Date() })
      .where(eq(s.guestSessions.id, closed.owner.guestSessionId));
    await list(closed.actor).expect(401);

    const me = await member();
    await harness.db
      .update(s.users)
      .set({ tokenVersion: me.user.tokenVersion + 1 })
      .where(eq(s.users.id, me.user.id));
    await list(me.actor).expect(401);
  });
});
