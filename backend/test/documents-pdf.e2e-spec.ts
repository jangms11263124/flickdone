import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { sha256Hex } from '../src/auth/auth-crypto';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import { writePolicySnapshot } from '../src/db/seed/import-policy';
import { ShapeEmbeddingProvider } from '../src/quotes/quote-rag.service';
import { createOrderFixture } from './support/order-creation.fixture';
import {
  createOrderAuthHarness,
  createServiceClient,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import {
  measured,
  quoteFixture,
  quoteRequest,
  quoteResult,
} from './support/quote-calculation.fixture';

/**
 * -194 견적서·주문서 PDF 동작표. 권한은 각 상세 조회와 같고(남의 것은 404),
 * 문서 내용(이름·금액 서식·원가 제외·여러 쪽)은 src/documents 단위 시험이 본다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('견적서·주문서 PDF (e2e)', () => {
  let harness: OrderAuthHarness;
  let customer: OrderLogin;
  let stranger: OrderLogin;
  let operator: OrderLogin;
  let admin: OrderLogin;

  beforeAll(async () => {
    // 견적은 실제 견적 받기 API로 만든다. 임베딩만 가짜 (quote-calculation e2e와 같음)
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ShapeEmbeddingProvider).useValue({
        embeddingVersion: 'quote-test-v1',
        embedShape: () =>
          Promise.resolve({
            vector: [1, 0],
            embeddingVersion: 'quote-test-v1',
          }),
      }),
    );
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
    customer = await registerAndLogin(harness);
    stranger = await registerAndLogin(harness);
    operator = await registerAndLogin(harness, 'OPERATOR');
    admin = await registerAndLogin(harness, 'ADMIN');
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(() => harness.db.execute(sql`DELETE FROM rate_limit_counters`));

  const server = () => harness.app.getHttpServer();
  const get = (path: string, authorization?: string) => {
    const pending = request(server())
      .get(`/api/v1${path}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    if (authorization) pending.set('Authorization', authorization);
    return pending;
  };
  const error = (res: request.Response) =>
    (JSON.parse((res.body as Buffer).toString('utf8')) as ErrorBody).error;
  function expectPdf(res: request.Response, fileName: string) {
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="${fileName}"`,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const text = (res.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+NanumGothic\b/);
  }
  /** 수량 100 이상은 운영자 검토(IN_REVIEW)로 간다 (quote-calculation e2e) */
  async function finalized(quantity = 50) {
    const f = await quoteFixture(harness, 1, { quantity });
    await measured(harness, f.files[0]!); // NOSONAR 단언을 빼면 tsc 오류(noUncheckedIndexedAccess)
    const { status } = quoteResult(
      (
        await quoteRequest(
          harness,
          f,
          'finalize',
          { acceptReview: true },
          randomUUID(),
        ).expect(201)
      ).body,
    );
    return { ...f, status, path: `/quotes/${f.quoteNo}/pdf` };
  }
  async function ordered() {
    const fixture = await createOrderFixture(harness.db, {
      owner: customer.user,
    });
    const res = await request(server())
      .post('/api/v1/orders')
      .set('Authorization', customer.authorization)
      .set('Idempotency-Key', randomUUID())
      .send(fixture.command)
      .expect(201);
    return { ...fixture, orderNo: (res.body as { orderNo: string }).orderNo };
  }

  describe('GET /quotes/{quoteNo}/pdf', () => {
    it('고객 본인·운영자·관리자는 가격이 확정된 견적서를 받는다', async () => {
      const f = await finalized();
      expect(f.status).toBe('QUOTED');
      for (const login of [f.customer, operator, admin])
        expectPdf(
          await get(f.path, login.authorization),
          `quote-${f.quoteNo}-r1.pdf`,
        );
    });

    it('주문된 견적(ACCEPTED)과 기한이 지난 견적(EXPIRED)도 받는다', async () => {
      const bought = await finalized();
      await request(server())
        .post('/api/v1/orders')
        .set('Authorization', bought.customer.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ quoteNo: bought.quoteNo, revisionNo: 1 })
        .expect(201);
      expectPdf(
        await get(bought.path, bought.customer.authorization),
        `quote-${bought.quoteNo}-r1.pdf`,
      );
      const late = await finalized();
      // 만료 작업이 돌기 전이어도 기한이 지난 QUOTED는 만료로 본다
      await harness.db
        .update(s.quotes)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(s.quotes.id, late.quote.id));
      expectPdf(
        await get(late.path, late.customer.authorization),
        `quote-${late.quoteNo}-r1.pdf`,
      );
    });

    it('검토 중(IN_REVIEW)·반려(REJECTED)·확정 전(DRAFT)은 409 QUOTE_PDF_UNAVAILABLE', async () => {
      const review = await finalized(100);
      expect(review.status).toBe('IN_REVIEW');
      const rejected = await finalized(100);
      await harness.db
        .update(s.quotes)
        .set({ status: 'REJECTED' })
        .where(eq(s.quotes.id, rejected.quote.id));
      const draft = await quoteFixture(harness);
      for (const [f, status] of [
        [review, 'IN_REVIEW'],
        [rejected, 'REJECTED'],
        [{ ...draft, path: `/quotes/${draft.quoteNo}/pdf` }, 'DRAFT'],
      ] as const) {
        const res = await get(f.path, f.customer.authorization);
        expect([res.status, error(res)]).toEqual([
          409,
          expect.objectContaining({
            code: 'QUOTE_PDF_UNAVAILABLE',
            details: { status },
          }),
        ]);
      }
    });

    it('남의 견적은 404, 로그인 없으면 상세 조회와 같은 오류', async () => {
      const f = await finalized();
      const other = await get(f.path, stranger.authorization);
      expect([other.status, error(other).code]).toEqual([404, 'NOT_FOUND']);
      const anonymous = await get(f.path);
      const detail = await get(`/quotes/${f.quoteNo}`);
      expect([anonymous.status, error(anonymous).code]).toEqual([
        detail.status,
        error(detail).code,
      ]);
      expect(anonymous.status).toBeGreaterThanOrEqual(401);
    });

    it('비회원은 자기 견적이어도 401 LOGIN_REQUIRED (받는 분 이름이 없다, 2차 QA 15)', async () => {
      const f = await finalized();
      const guestId = randomUUID();
      const token = randomUUID();
      await harness.db.insert(s.guestSessions).values({
        id: guestId,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + 86400000),
      });
      await harness.db
        .update(s.quotes)
        .set({ customerId: null, guestSessionId: guestId })
        .where(eq(s.quotes.id, f.quote.id));
      const detail = await request(server())
        .get(`/api/v1/quotes/${f.quoteNo}`)
        .set('Cookie', `orinu_guest=${token}`)
        .set('X-Requested-With', 'XMLHttpRequest');
      expect(detail.status).toBe(200);
      const res = await request(server())
        .get(`/api/v1${f.path}`)
        .set('Cookie', `orinu_guest=${token}`)
        .set('X-Requested-With', 'XMLHttpRequest');
      expect([res.status, (res.body as ErrorBody).error.code]).toEqual([
        401,
        'LOGIN_REQUIRED',
      ]);
    });
  });

  describe('GET /orders/{orderNo}/pdf', () => {
    it('고객 본인·운영자·관리자는 주문서를 받는다', async () => {
      const { orderNo } = await ordered();
      for (const login of [customer, operator, admin])
        expectPdf(
          await get(`/orders/${orderNo}/pdf`, login.authorization),
          `order-${orderNo}.pdf`,
        );
    });

    it('취소된 주문도 받는다', async () => {
      const { orderNo } = await ordered();
      await harness.db
        .update(s.orders)
        .set({ status: 'CANCELLED' })
        .where(eq(s.orders.orderNo, orderNo));
      expectPdf(
        await get(`/orders/${orderNo}/pdf`, customer.authorization),
        `order-${orderNo}.pdf`,
      );
    });

    it('남의 주문은 404, 외부 시스템 토큰·로그인 없음은 401', async () => {
      const { orderNo } = await ordered();
      const other = await get(`/orders/${orderNo}/pdf`, stranger.authorization);
      expect([other.status, error(other).code]).toEqual([404, 'NOT_FOUND']);
      const mes = await createServiceClient(harness);
      expect(
        (await get(`/orders/${orderNo}/pdf`, mes.authorization)).status,
      ).toBe(401);
      expect((await get(`/orders/${orderNo}/pdf`)).status).toBe(401);
    });
  });
});
