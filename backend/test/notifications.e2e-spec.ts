import { randomUUID } from 'node:crypto';
import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { eq, sql, type SQL } from 'drizzle-orm';
import { App } from 'supertest/types';
import { DRIZZLE } from '../src/db/drizzle.module';
import * as s from '../src/db/schema';
import { Mailer, type Mail } from '../src/mail/mailer';
import { NotificationDocumentCleanup } from '../src/notifications/notification-document-cleanup';
import { NotificationSender } from '../src/notifications/notification-sender';
import { QuoteService } from '../src/quotes/quote.service';
import { createLocalTestDatabase } from './support/local-test-database';
import { createOrderFixture } from './support/order-creation.fixture';

/** 이메일 알림 발송기 (docs/erd.md 7.4). 메일은 가짜 발송기로 받고, 발송기는 runOnce를 직접 부른다 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;
const RECIPIENT = 'buyer@notify.e2e.test';
type Row = typeof s.notifications.$inferSelect;
type Insert = typeof s.notifications.$inferInsert;
/** 시각은 DB 시계 기준(sql`now() …`)으로 넣을 수 있게 (Docker 시계가 PC와 어긋나도 안전) */
type Values = { [K in keyof Insert]?: Insert[K] | SQL };

describeIfDb('이메일 알림 발송기 (e2e)', () => {
  let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
  let app: INestApplication<App>;
  let sender: NotificationSender;
  let fixture: Awaited<ReturnType<typeof createOrderFixture>>;
  let order: typeof s.orders.$inferSelect;
  const sent: Mail[] = [];
  let during: ((mail: Mail) => Promise<void>) | undefined; // 메일을 보내는 도중에 할 일
  let failWith: Error | undefined;
  let key = 0;

  const db = () => context.db;
  const get = async (id: string): Promise<Row> => {
    const [row] = await db()
      .select()
      .from(s.notifications)
      .where(eq(s.notifications.id, id));
    if (!row) throw new Error(`알림 없음: ${id}`);
    return row;
  };
  /** 지금(DB 시각)부터 그 시각까지 남은 초 */
  const secondsUntil = async (
    id: string,
    column: 'lease_until' | 'next_attempt_at',
  ) => {
    const { rows } = await context.pool.query<{ s: number }>(
      `SELECT extract(epoch FROM ${column} - now())::float AS s FROM notifications WHERE id = $1`,
      [id],
    );
    return rows[0]?.s ?? Number.NaN;
  };
  async function notification(values: Values = {}) {
    const [row] = await db()
      .insert(s.notifications)
      .values({
        id: randomUUID(),
        userId: fixture.user.id,
        orderId: order.id,
        template: 'ORDER_PRINTING',
        recipientEmail: RECIPIENT,
        dedupeKey: `TEST:${++key}:1`, // 끝 칸 = 주문 이벤트 순번 1(접수)
        ...values,
      })
      .returning();
    if (!row) throw new Error('알림 생성 실패');
    return row;
  }
  /** 견적 검토 결과 알림. 한 번에 하나만 만든다 (끝 칸 = 리비전 1) */
  const review = (template: string) =>
    notification({
      template,
      orderId: null,
      quoteId: fixture.quote.id,
      dedupeKey: `QUOTE_REVIEWED:${fixture.quote.id}:1`,
    });
  const past = sql`now() - interval '1 second'`;
  const future = sql`now() + interval '1 minute'`;
  const smtpError = (code: string, responseCode?: number) =>
    Object.assign(new Error(`보낼 수 없음 <${RECIPIENT}>`), {
      code,
      responseCode,
    });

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
        send: async (mail: Mail) => {
          await during?.(mail);
          if (failWith) throw failWith;
          sent.push(mail);
        },
      })
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    sender = app.get(NotificationSender);

    fixture = await createOrderFixture(db());
    const [created] = await db()
      .insert(s.orders)
      .values({
        id: randomUUID(),
        orderNo: 'ORD-261023-0001',
        customerId: fixture.user.id,
        quoteId: fixture.quote.id,
        quoteRevisionId: fixture.revision.id,
        status: 'QUEUED',
        paymentStatus: 'PAID',
        itemsTotalKrw: 27000,
        totalKrw: 27000,
        vatKrw: 2700,
        vatRate: '0.1000',
      })
      .returning();
    if (!created) throw new Error('주문 생성 실패');
    order = created;
    await db().insert(s.orderStatusEvents).values({
      id: randomUUID(),
      orderId: order.id,
      seq: 1,
      toStatus: 'RECEIVED',
      applied: true,
      actorType: 'CUSTOMER',
      source: 'WEB',
      occurredAt: new Date(),
    });
  });

  beforeEach(async () => {
    await db().delete(s.notifications);
    sent.length = 0;
    during = undefined;
    failWith = undefined;
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app?.close();
    await context?.dispose();
  });

  describe('집기', () => {
    it('PENDING을 SENDING·시도 1·새 토큰·2분 점유로 집고, 저장한 주소로 보낸 뒤 SENT', async () => {
      const row = await notification();
      let claimed: Row | undefined;
      let claimedLease = 0;
      let sendingLease = 0;
      // 집은 직후(내용을 만들 때) 점유를 보고, 점유를 10초로 줄여 둔다 → 보내기 직전 연장을 확인
      const render = sender.render.bind(sender);
      jest.spyOn(sender, 'render').mockImplementationOnce(async (r) => {
        claimed = await get(r.id);
        claimedLease = await secondsUntil(r.id, 'lease_until');
        await db()
          .update(s.notifications)
          .set({ leaseUntil: sql`now() + interval '10 seconds'` })
          .where(eq(s.notifications.id, r.id));
        return render(r);
      });
      during = async () => {
        sendingLease = await secondsUntil(row.id, 'lease_until');
      };
      expect(await sender.runOnce()).toBe(true);
      expect(claimed).toMatchObject({ status: 'SENDING', attempts: 1 });
      expect(claimed?.sendToken).toEqual(expect.any(String));
      expect(claimedLease).toBeGreaterThan(100);
      expect(claimedLease).toBeLessThanOrEqual(120);
      expect(sendingLease).toBeGreaterThan(100); // 10초로 줄인 점유를 보내기 직전에 2분으로 연장
      expect(sent.map((m) => m.to)).toEqual([RECIPIENT]); // 계정 주소(fixture.user.email)가 아님
      expect(fixture.user.email).not.toBe(RECIPIENT);
      const done = await get(row.id);
      expect(done).toMatchObject({
        status: 'SENT',
        attempts: 1,
        leaseUntil: null,
        lastError: null,
      });
      expect(done.sentAt).toBeInstanceOf(Date);
    });

    it('재시도 시각이 안 된 PENDING은 안 집고, 시각이 지나면 집는다', async () => {
      const row = await notification({ nextAttemptAt: future });
      expect(await sender.runOnce()).toBe(false);
      expect(await get(row.id)).toMatchObject({
        status: 'PENDING',
        attempts: 0,
      });
      await db()
        .update(s.notifications)
        .set({ nextAttemptAt: past })
        .where(eq(s.notifications.id, row.id));
      expect(await sender.runOnce()).toBe(true);
      expect((await get(row.id)).status).toBe('SENT');
    });

    it('점유가 끝난 SENDING(시도 2)은 다시 집는다: 시도 3, 토큰 새로', async () => {
      const oldToken = randomUUID();
      const row = await notification({
        status: 'SENDING',
        attempts: 2,
        sendToken: oldToken,
        leaseUntil: past,
      });
      let token: string | null = null;
      during = async () => {
        token = (await get(row.id)).sendToken;
      };
      expect(await sender.runOnce()).toBe(true);
      expect(token).not.toBe(oldToken);
      expect(await get(row.id)).toMatchObject({ status: 'SENT', attempts: 3 });
    });

    it('점유가 끝난 SENDING인데 이미 5번 시도했으면 보내지 않고 FAILED', async () => {
      const row = await notification({
        status: 'SENDING',
        attempts: 5,
        sendToken: randomUUID(),
        leaseUntil: past,
      });
      expect(await sender.runOnce()).toBe(false);
      expect(await get(row.id)).toMatchObject({
        status: 'FAILED',
        lastError: 'LEASE_EXPIRED',
        attempts: 5,
      });
      expect(sent).toHaveLength(0);
    });

    it('아직 점유 중인 SENDING은 안 집는다', async () => {
      const row = await notification({
        status: 'SENDING',
        attempts: 1,
        sendToken: randomUUID(),
        leaseUntil: future,
      });
      expect(await sender.runOnce()).toBe(false);
      expect(await get(row.id)).toMatchObject({
        status: 'SENDING',
        attempts: 1,
      });
    });

    it('SENT·FAILED·CANCELLED는 안 집는다', async () => {
      for (const status of ['SENT', 'FAILED', 'CANCELLED'] as const)
        await notification({ status, attempts: 1 });
      expect(await sender.runOnce()).toBe(false);
      expect(sent).toHaveLength(0);
    });

    it('다른 발송기가 잠근 알림은 건너뛰고 다음 알림을 집는다 (SKIP LOCKED)', async () => {
      const locked = await notification({
        createdAt: sql`now() - interval '1 minute'`,
      });
      const free = await notification();
      const client = await context.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'SELECT 1 FROM notifications WHERE id = $1 FOR UPDATE',
          [locked.id],
        );
        expect(await sender.runOnce()).toBe(true);
        expect((await get(free.id)).status).toBe('SENT');
        expect((await get(locked.id)).status).toBe('PENDING');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('오래된 알림부터 보낸다', async () => {
      const newer = await notification({ createdAt: sql`now()` });
      const older = await notification({
        createdAt: sql`now() - interval '1 minute'`,
      });
      expect(await sender.runOnce()).toBe(true);
      expect((await get(older.id)).status).toBe('SENT');
      expect((await get(newer.id)).status).toBe('PENDING');
    });
  });

  describe('보내기와 결과 기록', () => {
    it('종료가 시작된 뒤 집은 알림은 보내지 않는다 (점유가 끝나면 다른 인스턴스가 다시 집음)', async () => {
      // 같은 DB·가짜 발송기를 쓰는 두 번째 발송기를 멈춘 상태로 만든다 (공용 sender는 계속 써야 하므로)
      const stopped = new NotificationSender(
        context.db,
        app.get(Mailer),
        app.get(ConfigService),
      );
      await stopped.onModuleDestroy();
      const row = await notification();
      expect(await stopped.runOnce()).toBe(true);
      expect(sent).toHaveLength(0);
      expect(await get(row.id)).toMatchObject({
        status: 'SENDING',
        attempts: 1,
      });
    });

    it('집은 뒤 보내기 전에 취소되면(점유 연장 0행) 보내지 않고 그대로 둔다', async () => {
      const row = await notification();
      const render = sender.render.bind(sender);
      jest.spyOn(sender, 'render').mockImplementationOnce(async (r) => {
        await db()
          .update(s.notifications)
          .set({ status: 'CANCELLED' })
          .where(eq(s.notifications.id, r.id));
        return render(r);
      });
      expect(await sender.runOnce()).toBe(true);
      expect(sent).toHaveLength(0);
      expect(await get(row.id)).toMatchObject({
        status: 'CANCELLED',
        attempts: 1,
      });
    });

    it('실패(시도 1)면 PENDING + 오류 코드 + 1분 뒤 재시도. 로그·기록에 주소를 남기지 않는다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification();
      failWith = smtpError('EENVELOPE', 550);
      expect(await sender.runOnce()).toBe(true);
      const after = await get(row.id);
      expect(after).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: 'EENVELOPE 550',
        leaseUntil: null,
      });
      const wait = await secondsUntil(row.id, 'next_attempt_at');
      expect(wait).toBeGreaterThan(50);
      expect(wait).toBeLessThanOrEqual(60);
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain(row.id);
      expect(logged).not.toContain(RECIPIENT);
      expect(after.lastError).not.toContain(RECIPIENT);
    });

    it.each([
      [1, 60],
      [2, 5 * 60],
      [3, 15 * 60],
      [4, 60 * 60],
    ])(
      '%i번째 실패 뒤 재시도 간격은 %i초 (1·5·15·60분)',
      async (attempt, seconds) => {
        jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        const row = await notification({ attempts: attempt - 1 });
        failWith = smtpError('ECONNECTION');
        await sender.runOnce();
        expect(await get(row.id)).toMatchObject({
          status: 'PENDING',
          attempts: attempt,
          lastError: 'ECONNECTION',
        });
        const wait = await secondsUntil(row.id, 'next_attempt_at');
        expect(wait).toBeGreaterThan(seconds - 10);
        expect(wait).toBeLessThanOrEqual(seconds);
      },
    );

    it('5번째 시도도 실패하면 FAILED (재시도 없음)', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification({ attempts: 4 });
      failWith = new Error('코드 없는 오류');
      await sender.runOnce();
      expect(await get(row.id)).toMatchObject({
        status: 'FAILED',
        attempts: 5,
        lastError: 'SEND_FAILED',
        nextAttemptAt: null,
      });
    });

    it('보내는 사이 다른 발송기가 다시 집었으면(토큰이 바뀜) 결과를 기록하지 않고 경고만 남긴다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification();
      const other = randomUUID();
      during = async () => {
        await db()
          .update(s.notifications)
          .set({ sendToken: other })
          .where(eq(s.notifications.id, row.id));
      };
      await sender.runOnce();
      expect(await get(row.id)).toMatchObject({
        status: 'SENDING',
        sendToken: other,
        sentAt: null,
      });
      expect(warn).toHaveBeenCalledWith(
        `알림이 취소됐거나 점유를 잃음(보냈지만 SENT로 기록하지 못함) ${row.id} ORDER_PRINTING`,
      );
    });

    it('시나리오 7: 발송기 A가 멈춘 사이 B가 같은 알림을 다시 집어 보내면, A의 늦은 결과는 0행이고 B의 결과만 남는다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification();
      const b = new NotificationSender(
        db(),
        app.get(Mailer),
        app.get(ConfigService),
      );
      let tokenA: string | null = null;
      let afterB: Row | undefined;
      during = async () => {
        during = undefined; // B가 보낼 때는 다시 끼어들지 않는다
        tokenA = (await get(row.id)).sendToken;
        // A가 보내는 도중 멈춰 점유가 끝났다
        await db()
          .update(s.notifications)
          .set({ leaseUntil: past })
          .where(eq(s.notifications.id, row.id));
        expect(await b.runOnce()).toBe(true);
        afterB = await get(row.id);
      };
      await sender.runOnce();
      expect(afterB).toMatchObject({ status: 'SENT', attempts: 2 });
      expect(afterB!.sendToken).not.toBe(tokenA);
      expect(await get(row.id)).toEqual(afterB);
      expect(warn).toHaveBeenCalledWith(
        `알림이 취소됐거나 점유를 잃음(보냈지만 SENT로 기록하지 못함) ${row.id} ORDER_PRINTING`,
      );
    });

    it('모르는 종류(template)면 참조 행을 읽지 않고 보내지 않으며, 배포 중일 수 있어 재시도한다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const render = jest.spyOn(sender, 'render');
      const row = await notification({
        template: 'SOMETHING_NEW',
        dedupeKey: `PAYMENT:${randomUUID()}`, // 없는 결제를 가리켜도 RENDER_FAILED가 아님 → 참조 행을 읽지 않음
      });
      expect(await sender.runOnce()).toBe(true);
      expect(sent).toHaveLength(0);
      await expect(render.mock.results[0]?.value).resolves.toBeUndefined();
      expect(await get(row.id)).toMatchObject({
        status: 'PENDING',
        lastError: 'UNKNOWN_TEMPLATE',
        attempts: 1,
      });
    });

    it('점유가 끝난 5번째 알림을 FAILED로 돌릴 때 경고를 남긴다 (주소 없이)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification({
        status: 'SENDING',
        attempts: 5,
        sendToken: randomUUID(),
        leaseUntil: past,
      });
      await sender.runOnce();
      expect(warn).toHaveBeenCalledWith(
        `알림 발송 포기 ${row.id} ORDER_PRINTING: LEASE_EXPIRED`,
      );
    });

    it('결제 알림은 그 주문의 결제 기록만 읽는다 (다른 주문의 금액을 보내지 않음)', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const other = await createOrderFixture(db());
      const [otherOrder] = await db()
        .insert(s.orders)
        .values({
          id: randomUUID(),
          orderNo: 'ORD-261023-0002',
          customerId: other.user.id,
          quoteId: other.quote.id,
          quoteRevisionId: other.revision.id,
          status: 'QUEUED',
          paymentStatus: 'PAID',
          itemsTotalKrw: 27000,
          totalKrw: 27000,
          vatKrw: 2700,
          vatRate: '0.1000',
        })
        .returning();
      const paymentId = randomUUID();
      await db().insert(s.payments).values({
        id: paymentId,
        orderId: otherOrder!.id,
        kind: 'PAYMENT',
        status: 'SUCCEEDED',
        amountKrw: 12345,
        occurredAt: new Date(),
      });
      const row = await notification({
        template: 'PAYMENT_CONFIRMED',
        dedupeKey: `PAYMENT:${paymentId}`, // 이 알림은 order(ORD-…0001)의 것
      });
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      expect(await get(row.id)).toMatchObject({
        status: 'PENDING',
        lastError: 'RENDER_FAILED',
      });
    });

    it('내용을 만들 수 없으면(결제 기록 없음) 보내지 않고 재시도로 돌린다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await notification({
        template: 'PAYMENT_CONFIRMED',
        dedupeKey: `PAYMENT:${randomUUID()}`,
      });
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      expect(await get(row.id)).toMatchObject({
        status: 'PENDING',
        lastError: 'RENDER_FAILED',
      });
    });

    it('가리키는 주문 이벤트가 없으면 빈 사유·0원 청구로 보내지 않고 재시도로 돌린다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const rejected = await notification({
        template: 'ORDER_REJECTED',
        dedupeKey: `ORDER:${order.id}:999`,
      });
      const charge = await notification({
        template: 'ORDER_REMAKE_CHARGE',
        dedupeKey: `REMAKE_CHARGE:${order.id}:998`,
      });
      await sender.runOnce();
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      for (const id of [rejected.id, charge.id])
        expect(await get(id)).toMatchObject({
          status: 'PENDING',
          lastError: 'RENDER_FAILED',
        });
    });
  });

  describe('빈 값 메일을 보내지 않는다 (리뷰 반영)', () => {
    it('가격이 없는 견적: 반려 메일은 나가고, 승인 메일은 0원으로 보내지 않고 재시도', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await db()
        .update(s.quoteRevisions)
        .set({ totalKrw: null, vatKrw: null })
        .where(eq(s.quoteRevisions.id, fixture.revision.id));
      try {
        const rejected = await review('QUOTE_REJECTED');
        await sender.runOnce();
        expect((await get(rejected.id)).status).toBe('SENT');
        expect(sent[0]?.subject).toContain('견적이 반려되었습니다');
        await db().delete(s.notifications);
        const approved = await review('QUOTE_APPROVED');
        await sender.runOnce();
        expect(await get(approved.id)).toMatchObject({
          status: 'PENDING',
          lastError: 'RENDER_FAILED',
        });
        expect(sent).toHaveLength(1);
      } finally {
        await db()
          .update(s.quoteRevisions)
          .set({ totalKrw: 27000, vatKrw: 2700 })
          .where(eq(s.quoteRevisions.id, fixture.revision.id));
      }
    });

    it('주문 행에 견적 종류, 견적 행에 주문 종류면 "undefined" 메일을 보내지 않고 재시도', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const onOrder = await notification({ template: 'QUOTE_APPROVED' });
      const onQuote = await notification({
        template: 'ORDER_SHIPPED',
        orderId: null,
        quoteId: fixture.quote.id,
        dedupeKey: `QUOTE_REVIEWED:${fixture.quote.id}:1`,
      });
      await sender.runOnce();
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      for (const id of [onOrder.id, onQuote.id])
        expect(await get(id)).toMatchObject({
          status: 'PENDING',
          lastError: 'RENDER_FAILED',
        });
    });

    it('DB 장애 같은 오류는 RENDER_FAILED로 처리하지 않고 위로 올리며, 점유가 끝나면 다시 집어 보낸다', async () => {
      const row = await notification();
      jest.spyOn(sender, 'render').mockRejectedValueOnce(
        Object.assign(new Error('Failed query'), {
          cause: { code: '57P01' },
        }),
      );
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      await expect(sender.runOnce()).rejects.toThrow('Failed query');
      expect(error).toHaveBeenCalledWith(
        `알림 처리 중단 ${row.id} ORDER_PRINTING: 57P01`,
      ); // 어느 알림에서 멈췄는지 남긴다
      expect(await get(row.id)).toMatchObject({
        status: 'SENDING',
        attempts: 1,
        lastError: null,
      });
      expect(sent).toHaveLength(0);
      // 점유(2분)가 끝난 것으로 만들면 다음 회차가 다시 집어 보낸다
      await db()
        .update(s.notifications)
        .set({ leaseUntil: past })
        .where(eq(s.notifications.id, row.id));
      expect(await sender.runOnce()).toBe(true);
      expect(await get(row.id)).toMatchObject({ status: 'SENT', attempts: 2 });
    });

    it('알림 키 형식이 틀리면(순번·int4 범위·결제 id) DB 오류가 아니라 RENDER_FAILED로 재시도', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const badSeq = await notification({
        template: 'ORDER_REJECTED',
        dedupeKey: `ORDER:${order.id}:abc`,
      });
      const hugeSeq = await notification({
        template: 'ORDER_REJECTED',
        dedupeKey: `ORDER:${order.id}:9999999999`,
      });
      const badPayment = await notification({
        template: 'PAYMENT_CONFIRMED',
        dedupeKey: 'PAYMENT:not-a-uuid',
      });
      await sender.runOnce();
      await sender.runOnce();
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      for (const id of [badSeq.id, hugeSeq.id, badPayment.id])
        expect(await get(id)).toMatchObject({
          status: 'PENDING',
          lastError: 'RENDER_FAILED',
        });
    });
  });

  describe('메일 내용은 보낼 때 DB에서 읽는다', () => {
    let seq = 1;
    async function event(
      values: Partial<typeof s.orderStatusEvents.$inferInsert>,
    ) {
      await db()
        .insert(s.orderStatusEvents)
        .values({
          id: randomUUID(),
          orderId: order.id,
          seq: ++seq,
          toStatus: 'QUEUED',
          applied: true,
          actorType: 'OPERATOR',
          source: 'WEB',
          occurredAt: new Date(),
          ...values,
        });
      return seq;
    }

    it('결제 확인: 알림 키의 결제 기록 금액', async () => {
      const paymentId = randomUUID();
      await db().insert(s.payments).values({
        id: paymentId,
        orderId: order.id,
        kind: 'PAYMENT',
        status: 'SUCCEEDED',
        amountKrw: 10000, // 주문 청구 금액(29,700원)과 달라야 결제 기록을 읽었는지 알 수 있다
        occurredAt: new Date(),
      });
      await notification({
        template: 'PAYMENT_CONFIRMED',
        dedupeKey: `PAYMENT:${paymentId}`,
      });
      await sender.runOnce();
      expect(sent[0]?.text).toContain('결제 금액: 10,000원');
    });

    it('주문 반려: 그 이벤트의 사유, 그리고 알림을 만든 뒤 바뀐 환불 상태(보낼 때 읽음)', async () => {
      const n = await event({ toStatus: 'REJECTED', reason: '출력 불가 형상' });
      await notification({
        template: 'ORDER_REJECTED',
        dedupeKey: `ORDER:${order.id}:${n}`,
      });
      // 알림을 만든 뒤에 바뀐 값이 메일에 들어가야 한다 (내용을 저장해 두지 않음)
      await db()
        .update(s.orders)
        .set({ paymentStatus: 'REFUND_REQUESTED' })
        .where(eq(s.orders.id, order.id));
      await sender.runOnce();
      await db()
        .update(s.orders)
        .set({ paymentStatus: 'PAID' })
        .where(eq(s.orders.id, order.id));
      expect(sent[0]?.subject).toBe(
        '[flickdone] 주문이 반려되었습니다 (ORD-261023-0001)',
      );
      expect(sent[0]?.text).toContain('사유: 출력 불가 형상');
      expect(sent[0]?.text).toContain('환불');
    });

    it('추가 청구 안내: 그 되돌림 기록의 청구액·부가세(주문 부가세율)·새 납기', async () => {
      const n = await event({
        fromStatus: 'PRINTING',
        isRollback: true,
        fault: 'CUSTOMER',
        reason: '고객 파일 오류',
        remakeChargeKrw: 30000,
        remakeDueDate: new Date('2026-11-02T00:00:00Z'),
      });
      await notification({
        template: 'ORDER_REMAKE_CHARGE',
        dedupeKey: `REMAKE_CHARGE:${order.id}:${n}`,
      });
      await sender.runOnce();
      expect(sent[0]?.text).toContain('30,000원 + 부가세 3,000원 = 33,000원');
      expect(sent[0]?.text).toContain('새 예상 납기: 2026-11-02');
    });
  });

  describe('견적서·주문서 PDF 첨부와 저장본 (S15P31D110-362)', () => {
    const documentOf = async (id: string) =>
      (
        await db()
          .select()
          .from(s.notificationDocuments)
          .where(eq(s.notificationDocuments.notificationId, id))
      )[0];

    it('승인 메일에 견적서를 붙여 저장하고, 재시도 때는 저장본을 그대로 보낸다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await review('QUOTE_APPROVED');
      failWith = smtpError('ECONNECTION');
      await sender.runOnce();
      const saved = await documentOf(row.id);
      expect(saved?.fileName).toBe(`quote-${fixture.quote.quoteNo}-r1.pdf`);
      expect(saved?.content.subarray(0, 5).toString('latin1')).toBe('%PDF-');

      // 저장본을 바꿔 두면 다시 만들지 않고 그 파일이 나간다
      const stored = Buffer.from('%PDF-stored');
      await db()
        .update(s.notificationDocuments)
        .set({ content: stored })
        .where(eq(s.notificationDocuments.notificationId, row.id));
      await db()
        .update(s.notifications)
        .set({ nextAttemptAt: past })
        .where(eq(s.notifications.id, row.id));
      failWith = undefined;
      await sender.runOnce();
      expect((await get(row.id)).status).toBe('SENT');
      expect(sent[0]?.attachments).toEqual([
        {
          filename: `quote-${fixture.quote.quoteNo}-r1.pdf`,
          content: stored,
          contentType: 'application/pdf',
        },
      ]);
    });

    it('조정 메일에도 견적서, 주문 접수 메일에는 주문서를 붙인다', async () => {
      const adjusted = await review('QUOTE_ADJUSTED');
      await sender.runOnce();
      await db().delete(s.notifications);
      const received = await notification({
        template: 'ORDER_RECEIVED',
        dedupeKey: `ORDER:${order.id}:1`,
      });
      await sender.runOnce();
      expect(sent.map((m) => m.attachments?.map((a) => a.filename))).toEqual([
        [`quote-${fixture.quote.quoteNo}-r1.pdf`],
        ['order-ORD-261023-0001.pdf'],
      ]);
      expect(await documentOf(adjusted.id)).toBeUndefined(); // 알림을 지우면 저장본도 함께
      expect((await documentOf(received.id))?.fileName).toBe(
        'order-ORD-261023-0001.pdf',
      );
    });

    it('다른 종류와 가격이 확정되지 않은 견적은 붙이지 않고 저장하지 않는다', async () => {
      const printing = await notification();
      await db()
        .update(s.quotes)
        .set({ status: 'IN_REVIEW' })
        .where(eq(s.quotes.id, fixture.quote.id));
      try {
        const approved = await review('QUOTE_APPROVED');
        await sender.runOnce();
        await sender.runOnce();
        expect(sent).toHaveLength(2);
        expect(sent.map((m) => m.attachments)).toEqual([undefined, undefined]);
        for (const id of [printing.id, approved.id])
          expect(await documentOf(id)).toBeUndefined();
      } finally {
        await db()
          .update(s.quotes)
          .set({ status: 'QUOTED' })
          .where(eq(s.quotes.id, fixture.quote.id));
      }
    });

    it('PDF를 만드는 사이 탈퇴로 취소되면 저장하지 않고 보내지 않는다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const row = await review('QUOTE_APPROVED');
      const render = sender.render.bind(sender);
      jest.spyOn(sender, 'render').mockImplementationOnce(async (claimed) => {
        const mail = await render(claimed);
        await db()
          .update(s.notifications)
          .set({ status: 'CANCELLED' })
          .where(eq(s.notifications.id, row.id));
        return mail;
      });
      await sender.runOnce();
      expect(sent).toHaveLength(0);
      expect(await documentOf(row.id)).toBeUndefined();
    });

    it('PDF를 못 만들면 실패 코드를 남기고 다시 시도하고, 2번째도 못 만들면 첨부 없이 보낸다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest
        .spyOn(QuoteService, 'documentPdf')
        .mockRejectedValue(
          Object.assign(new Error('글꼴 없음'), { code: 'ENOENT' }),
        );
      const row = await review('QUOTE_APPROVED');
      await sender.runOnce();
      const first = await get(row.id);
      expect([first.status, first.lastError]).toEqual([
        'PENDING',
        'ATTACHMENT_FAILED ENOENT',
      ]);
      expect(sent).toHaveLength(0);

      await db()
        .update(s.notifications)
        .set({ nextAttemptAt: past })
        .where(eq(s.notifications.id, row.id));
      await sender.runOnce();
      const second = await get(row.id);
      expect([second.status, second.attempts]).toEqual(['SENT', 2]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.attachments).toBeUndefined();
      expect(await documentOf(row.id)).toBeUndefined();
    });

    it('정리: 만든 지 30일 지난 저장본만 지운다', async () => {
      const old = await notification({ status: 'SENT' });
      const fresh = await notification({ status: 'SENT' });
      await db()
        .insert(s.notificationDocuments)
        .values([
          {
            notificationId: old.id,
            fileName: 'old.pdf',
            content: Buffer.from('%PDF-'),
            createdAt: sql`now() - interval '30 days 1 minute'`,
          },
          {
            notificationId: fresh.id,
            fileName: 'fresh.pdf',
            content: Buffer.from('%PDF-'),
            createdAt: sql`now() - interval '29 days'`,
          },
        ]);
      expect(await app.get(NotificationDocumentCleanup).runOnce()).toBe(1);
      expect(await documentOf(old.id)).toBeUndefined();
      expect((await documentOf(fresh.id))?.fileName).toBe('fresh.pdf');
    });
  });
});
