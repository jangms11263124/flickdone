import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { quoteResponseSchema } from '../src/ai/quote-intake.schema';
import { IntakeProvider } from '../src/ai/intake.types';
import { GUEST_COOKIE } from '../src/auth/guest-session';
import { sha256Hex } from '../src/auth/auth-crypto';
import { uuidv7 } from '../src/common/uuid';
import { PG_POOL } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { quoteListResponseSchema } from '../src/quotes/quote.schema';
import { ObjectStorage } from '../src/storage/object-storage';
import {
  createOrderAuthHarness,
  registerAndLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  measured,
  quoteFixture,
  quoteRequest,
  type QuoteFixture,
} from './support/quote-calculation.fixture';
import type { Pool } from 'pg';

let context: Awaited<ReturnType<typeof createOrderAuthHarness>>;
const complete = jest.fn();
const base = (f: QuoteFixture) => `/api/v1/quotes/${f.quoteNo}`;
const path = (f: QuoteFixture, itemNo?: number) =>
  itemNo === undefined ? base(f) : `${base(f)}/items/${itemNo}`;
const remove = (f: QuoteFixture, itemNo?: number) =>
  request(context.app.getHttpServer())
    .delete(path(f, itemNo))
    .set('Authorization', f.customer.authorization);
const items = (f: QuoteFixture) =>
  context.db
    .select()
    .from(s.quoteItems)
    .where(eq(s.quoteItems.quoteId, f.quote.id));
const quote = async (f: QuoteFixture) =>
  (
    await context.db.select().from(s.quotes).where(eq(s.quotes.id, f.quote.id))
  )[0]!;

describe('견적·품목 soft delete — 실제 인증·일회용 PostgreSQL, 모델 호출 없음', () => {
  beforeAll(async () => {
    context = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(IntakeProvider).useValue({ complete }),
    );
    await context.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  }, 30000);
  afterAll(async () => {
    expect(complete).not.toHaveBeenCalled();
    await context?.close();
  });
  beforeEach(async () => {
    await context.db.delete(s.rateLimitCounters);
  });

  it('품목만 제외하고 원본 파일·다른 품목을 보존하며 최신 견적을 반환한다', async () => {
    const f = await quoteFixture(context, 2);
    const before = await items(f);
    const deleteObject = jest.spyOn(context.app.get(ObjectStorage), 'delete');
    try {
      const result = quoteResponseSchema.parse(
        (await remove(f, 1).expect(200)).body,
      );
      expect(result.items.map((item) => item.itemNo)).toEqual([2]);
      expect(result.baseVersion).toBeTruthy();
      expect(result.status).toBe('DRAFT');
      const stored = await items(f);
      expect(stored).toHaveLength(2);
      expect(
        stored.find((item) => item.itemNo === 1)?.removedAt,
      ).toBeInstanceOf(Date);
      expect(stored.find((item) => item.itemNo === 2)).toEqual(
        before.find((item) => item.itemNo === 2),
      );
      const [file] = await context.db
        .select()
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, f.files[0]!.id));
      expect(file).toEqual(f.files[0]);
      expect(deleteObject).not.toHaveBeenCalled();
      const read = await request(context.app.getHttpServer())
        .get(base(f))
        .set('Authorization', f.customer.authorization)
        .expect(200);
      expect(quoteResponseSchema.parse(read.body).items).toEqual(result.items);
    } finally {
      deleteObject.mockRestore();
    }
  });

  it('마지막 품목을 삭제하면 견적도 삭제되어 목록과 직접 조회에서 사라진다', async () => {
    const f = await quoteFixture(context);
    expect(
      quoteResponseSchema.parse((await remove(f, 1).expect(200)).body).items,
    ).toEqual([]);
    expect((await quote(f)).deletedAt).toBeInstanceOf(Date);
    await request(context.app.getHttpServer())
      .get(base(f))
      .set('Authorization', f.customer.authorization)
      .expect(404);
    const response = await request(context.app.getHttpServer())
      .get('/api/v1/quotes')
      .set('Authorization', f.customer.authorization)
      .expect(200);
    expect(
      quoteListResponseSchema
        .parse(response.body)
        .items.some((item) => item.quoteNo === f.quoteNo),
    ).toBe(false);
    const [file] = await context.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, f.files[0]!.id));
    expect(file).toEqual(f.files[0]);
  });

  it('keepQuote=true면 마지막 품목을 빼도 빈 DRAFT로 남고 재추가해도 번호를 재사용하지 않는다', async () => {
    const f = await quoteFixture(context);
    expect(
      quoteResponseSchema.parse(
        (
          await request(context.app.getHttpServer())
            .delete(`${path(f, 1)}?keepQuote=true`)
            .set('Authorization', f.customer.authorization)
            .expect(200)
        ).body,
      ).items,
    ).toEqual([]);
    expect((await quote(f)).deletedAt).toBeNull();
    await quoteRequest(context, f, 'finalize').expect(400);
    await request(context.app.getHttpServer())
      .post(`${base(f)}/items`)
      .set('Authorization', f.customer.authorization)
      .send({
        fileId: f.files[0]!.publicId,
        materialCode: 'STD_GREY',
        quantity: 1,
      })
      .expect(201, { itemNo: 2 });
    await remove(f, 1).expect(404);
  });

  it('99번을 지워도 99개 번호 한도를 초기화하지 않는다', async () => {
    const f = await quoteFixture(context, 2);
    await context.db
      .update(s.quoteItems)
      .set({ itemNo: 99 })
      .where(eq(s.quoteItems.id, (await items(f))[0]!.id));
    await remove(f, 99).expect(200);
    const result = await request(context.app.getHttpServer())
      .post(`${base(f)}/items`)
      .set('Authorization', f.customer.authorization)
      .send({ fileId: f.files[0]!.publicId })
      .expect(400);
    expect(result.body).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it.each([0, 2, 100])('없는 품목 번호 %i는 변경 없이 404', async (itemNo) => {
    const f = await quoteFixture(context);
    const before = await quote(f);
    await remove(f, itemNo).expect(404);
    expect(await quote(f)).toEqual(before);
    expect((await items(f))[0]?.removedAt).toBeNull();
  });

  it.each(['1.5', 'abc'])('정수가 아닌 품목 번호 %s는 400', async (itemNo) => {
    const f = await quoteFixture(context);
    await request(context.app.getHttpServer())
      .delete(`${base(f)}/items/${itemNo}`)
      .set('Authorization', f.customer.authorization)
      .expect(400);
  });

  it('견적 버리기는 204이며 목록·조회에서 제외하고 원본·품목은 보존한다', async () => {
    const f = await quoteFixture(context);
    const before = await items(f);
    const result = await remove(f).expect(204);
    expect(result.text).toBe('');
    expect((await quote(f)).deletedAt).toBeInstanceOf(Date);
    expect(await items(f)).toEqual(before);
    await request(context.app.getHttpServer())
      .get(base(f))
      .set('Authorization', f.customer.authorization)
      .expect(404);
    const list = await request(context.app.getHttpServer())
      .get('/api/v1/quotes')
      .set('Authorization', f.customer.authorization)
      .expect(200);
    expect(quoteListResponseSchema.parse(list.body).items).toEqual([]);
    await remove(f).expect(404);
    await remove(f, 1).expect(404);
  });

  it('견적을 버리면 진행 중인 해석 기록을 포기로 닫고 끝난 기록은 그대로 둔다', async () => {
    const f = await quoteFixture(context);
    const log = async (round: number, error: string | null) => {
      const id = uuidv7();
      await context.db.insert(s.aiCallLogs).values({
        id,
        quoteId: f.quote.id,
        kind: 'INTERPRET',
        round,
        attemptNo: 1,
        error,
      });
      return id;
    };
    const done = await log(1, null);
    const pending = await log(2, 'IN_PROGRESS');
    await remove(f).expect(204);
    const rows = await context.db
      .select({ id: s.aiCallLogs.id, error: s.aiCallLogs.error })
      .from(s.aiCallLogs)
      .where(eq(s.aiCallLogs.quoteId, f.quote.id));
    expect(Object.fromEntries(rows.map((r) => [r.id, r.error]))).toEqual({
      [done]: null,
      [pending]: 'ABANDONED',
    });
  });

  it.each(['QUOTED', 'EXPIRED', 'REJECTED'] as const)(
    '%s 견적도 버릴 수 있고 사양서는 함께 지우며 리비전·품목은 남기고 주문은 404',
    async (status) => {
      const f = await quoteFixture(context);
      const specId = randomUUID();
      await context.db.insert(s.uploadedFiles).values({
        id: specId,
        publicId: `fil_${specId.slice(0, 18)}`,
        ownerId: f.customer.user.id,
        kind: 'SPEC_DOC',
        format: 'PDF',
        unit: 'MM',
        status: 'UPLOADED',
        uploadKey: `test/${specId}`,
        storageKey: `files/${specId}`,
        originalName: 'spec.pdf',
      });
      await context.db
        .update(s.quotes)
        .set({ status, specFileId: specId })
        .where(eq(s.quotes.id, f.quote.id));
      const revisions = () =>
        context.db
          .select()
          .from(s.quoteRevisions)
          .where(eq(s.quoteRevisions.quoteId, f.quote.id));
      const [beforeItems, beforeRevisions] = [
        await items(f),
        await revisions(),
      ];
      await remove(f).expect(204);
      const after = await quote(f);
      expect(after.deletedAt).toBeInstanceOf(Date);
      expect(after.status).toBe(status);
      expect(await items(f)).toEqual(beforeItems);
      expect(await revisions()).toEqual(beforeRevisions);
      const [spec] = await context.db
        .select({ deletedAt: s.uploadedFiles.deletedAt })
        .from(s.uploadedFiles)
        .where(eq(s.uploadedFiles.id, specId));
      expect(spec?.deletedAt).toBeInstanceOf(Date);
      const order = await request(context.app.getHttpServer())
        .post('/api/v1/orders')
        .set('Authorization', f.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ quoteNo: f.quoteNo, revisionNo: 1 })
        .expect(404);
      expect(order.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
    },
  );

  describe.each([
    [undefined, ['IN_REVIEW', 'ACCEPTED']],
    [1, ['QUOTED', 'IN_REVIEW', 'ACCEPTED', 'EXPIRED', 'REJECTED']],
  ] as const)('삭제 대상 품목=%s', (itemNo, blocked) => {
    it.each(blocked)('%s는 409·변경 없음', async (status) => {
      const f = await quoteFixture(context);
      await context.db
        .update(s.quotes)
        .set({ status })
        .where(eq(s.quotes.id, f.quote.id));
      const before = await quote(f);
      const result = await remove(f, itemNo).expect(409);
      expect(result.body).toMatchObject({
        error: { code: 'QUOTE_NOT_EDITABLE' },
      });
      expect(await quote(f)).toEqual(before);
      expect((await items(f))[0]?.removedAt).toBeNull();
    });

    it('다른 고객과 존재하지 않는 견적은 같은 404', async () => {
      const f = await quoteFixture(context);
      const other = await registerAndLogin(context);
      await request(context.app.getHttpServer())
        .delete(path(f, itemNo))
        .set('Authorization', other.authorization)
        .expect(404);
      await remove({ ...f, quoteNo: 'Q-000000-0000' }, itemNo).expect(404);
      expect((await quote(f)).deletedAt).toBeNull();
    });

    it.each(['OPERATOR', 'ADMIN'] as const)(
      '%s는 고객 견적 삭제 불가',
      async (role) => {
        const f = await quoteFixture(context);
        const staff = await registerAndLogin(context, role);
        await request(context.app.getHttpServer())
          .delete(path(f, itemNo))
          .set('Authorization', staff.authorization)
          .expect(403);
      },
    );

    it('본인 비회원 세션만 허용하고 CSRF·무효 JWT 우회를 막는다', async () => {
      const f = await quoteFixture(context);
      const token = randomUUID();
      const [guest] = await context.db
        .insert(s.guestSessions)
        .values({
          id: randomUUID(),
          tokenHash: sha256Hex(token),
          expiresAt: new Date(Date.now() + 60000),
        })
        .returning();
      await context.db
        .update(s.quotes)
        .set({ customerId: null, guestSessionId: guest!.id })
        .where(eq(s.quotes.id, f.quote.id));
      const cookie = `${GUEST_COOKIE}=${token}`;
      await remove(f, itemNo).expect(404);
      await request(context.app.getHttpServer())
        .delete(path(f, itemNo))
        .set('Cookie', cookie)
        .expect(403);
      await request(context.app.getHttpServer())
        .delete(path(f, itemNo))
        .set('Cookie', cookie)
        .set('X-Requested-With', 'XMLHttpRequest')
        .set('Authorization', 'Bearer invalid')
        .expect(401);
      await request(context.app.getHttpServer())
        .delete(path(f, itemNo))
        .set('Cookie', cookie)
        .set('X-Requested-With', 'XMLHttpRequest')
        .expect(itemNo === undefined ? 204 : 200);
    });
  });

  it('같은 품목 동시 삭제는 한 번만 반영한다', async () => {
    const f = await quoteFixture(context);
    const results = await Promise.all([remove(f, 1), remove(f, 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await items(f)).toHaveLength(1);
  });

  it('견적 갱신 저장 실패 시 품목 삭제도 롤백한다', async () => {
    const f = await quoteFixture(context);
    const pool = context.app.get<Pool>(PG_POOL);
    const before = await quote(f);
    await pool.query(
      "CREATE FUNCTION deletion_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test write failure'; END $$",
    );
    await pool.query(
      'CREATE TRIGGER deletion_test_fail BEFORE UPDATE ON quotes FOR EACH ROW EXECUTE FUNCTION deletion_test_fail()',
    );
    try {
      await remove(f, 1).expect(500);
      expect((await items(f))[0]?.removedAt).toBeNull();
      expect(await quote(f)).toEqual(before);
    } finally {
      await pool.query('DROP TRIGGER deletion_test_fail ON quotes');
      await pool.query('DROP FUNCTION deletion_test_fail()');
    }
  });

  it('확정과 품목 삭제가 겹쳐도 확정 리비전과 활성 품목이 일치한다', async () => {
    const f = await quoteFixture(context, 2, { quantity: 1 });
    for (const file of f.files) await measured(context, file);
    const results = await Promise.all([
      remove(f, 1),
      quoteRequest(context, f, 'finalize'),
    ]);
    expect([200, 409]).toContain(results[0].status);
    expect(results[1].status).toBe(201);
    const active = (await items(f)).filter((item) => !item.removedAt);
    const revisions = await context.db
      .select()
      .from(s.quoteRevisionItems)
      .where(eq(s.quoteRevisionItems.quoteId, f.quote.id));
    expect(revisions.map((item) => item.itemNo).sort()).toEqual(
      active.map((item) => item.itemNo).sort(),
    );
    expect(active).toHaveLength(results[0].status === 200 ? 1 : 2);
  });
});
