import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  asc,
  eq,
  gte,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { Tx } from '../common/idempotency.service';
import type { Env } from '../config/env';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { isIssuedQuote } from '../documents/business-documents';
import {
  notificationDocuments,
  notifications,
  orders,
  orderStatusEvents,
  payments,
  quoteRevisions,
  quotes,
  reviewTasks,
} from '../db/schema';
import { errorCode, Mailer, type Mail } from '../mail/mailer';
import { OrderQueryService } from '../orders/order-query.service';
import { remakeVatKrw } from '../orders/order-remake';
import { QuoteService } from '../quotes/quote.service';
import { readFinalizedQuote } from '../quotes/quote-read';
import {
  hasTemplate,
  MissingFactError,
  notificationMail,
  type MailFacts,
} from './notification-mail';

type Notification = typeof notifications.$inferSelect;
/** 이번 회차에 집은 알림: 점유 토큰이 반드시 있다 */
type Claimed = Notification & { sendToken: string };

const MAX_ATTEMPTS = 5;
/** PDF를 붙이는 알림 종류 (S15P31D110-362). 반려·결제 확인 등은 붙이지 않는다 */
const ATTACHED: Partial<Record<string, 'QUOTE' | 'ORDER'>> = {
  QUOTE_APPROVED: 'QUOTE',
  QUOTE_ADJUSTED: 'QUOTE',
  ORDER_RECEIVED: 'ORDER',
};
/** PDF는 덧붙이는 파일이라, 이만큼 시도해도 못 만들면 첨부 없이 보낸다 (입금 안내가 든 주문 접수 메일까지 막지 않게) */
const ATTACH_TRIES = 2;
const lease = () => sql`now() + interval '2 minutes'`; // 메일 호출 제한(SEND_TIMEOUT_MS 30초) + 기록보다 충분히 길게
/** n번째 실패 뒤 다시 보낼 때까지: 1·5·15분, 4번째부터 60분 */
const retryMinutes = (attempt: number) => [1, 5, 15][attempt - 1] ?? 60;
const POLL_MS = 5_000;
const SEND_TIMEOUT_MS = 30_000; // ERD 7.4 메일 호출 시간 제한
const SHUTDOWN_WAIT_MS = SEND_TIMEOUT_MS + 5_000; // 보내는 1건 + 결과 기록

/**
 * SMTP 시간 제한은 단계별 무응답 기준이라 전체 시간을 따로 묶는다 → 점유(2분) 안에 끝남.
 * 넘으면 실패로 보고 재시도한다(그사이 메일이 나갔으면 드물게 중복, ERD 7.4 중복 발송)
 */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          Object.assign(new Error('발송 시간 초과'), { code: 'SEND_TIMEOUT' }),
        ),
      ms,
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** 알림 키의 마지막 칸 (`ORDER:{id}:{seq}`, `REMAKE_CHARGE:{id}:{seq}`, `PAYMENT:{id}`, `QUOTE_REVIEWED:{id}:{revisionNo}` — ERD 7.4) */
const keyTail = (dedupeKey: string) =>
  dedupeKey.slice(dedupeKey.lastIndexOf(':') + 1);
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** 키 끝 칸의 순번(이벤트 seq·리비전 번호). 형식이 틀리면 DB 오류가 아니라 이 알림의 RENDER_FAILED */
function seqOf(dedupeKey: string): number {
  const n = Number(keyTail(dedupeKey));
  if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647)
    // int4 범위 밖이면 DB가 22003으로 거절
    throw new MissingFactError('알림 키의 순번 형식이 틀렸습니다.');
  return n;
}

function paymentIdOf(dedupeKey: string): string {
  const id = keyTail(dedupeKey);
  if (!UUID.test(id))
    throw new MissingFactError('알림 키의 결제 id 형식이 틀렸습니다.');
  return id;
}

/**
 * 이메일 알림 발송기 (docs/erd.md 7.4). 업무 트랜잭션이 PENDING으로 쌓은 알림을 1건씩 점유해 보낸다.
 * 여러 인스턴스가 함께 돌아도 SKIP LOCKED·send_token 조건으로 한 건은 한 발송기만 보낸다
 */
@Injectable()
export class NotificationSender
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationSender.name);
  private timer: NodeJS.Timeout | undefined;
  private current: Promise<void> | undefined; // 진행 중인 drain
  private stopping = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly mailer: Mailer,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    // 테스트는 runOnce를 직접 부른다 (주기 실행이 테스트의 알림을 먼저 집지 않게)
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    // SMTP가 없으면 SmtpMailer가 조용히 건너뛰므로, 돌리면 보내지 않은 알림이 SENT가 된다
    if (!this.config.get('SMTP_URL', { infer: true })) {
      this.logger.warn('SMTP_URL이 없어 알림 발송기를 켜지 않음');
      return;
    }
    this.timer = setInterval(() => this.tick(), POLL_MS);
  }

  /**
   * 종료 때 보내는 중인 메일의 결과를 DB 연결이 닫히기 전에 기록한다 (안 기다리면 SENDING으로 남아 다시 보냄).
   * DB가 멈춰도 종료가 막히지 않게 최대 35초만 기다린다
   */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    let timer: NodeJS.Timeout | undefined;
    const capped = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SHUTDOWN_WAIT_MS);
    });
    await Promise.race([this.current, capped]);
    clearTimeout(timer);
  }

  private tick(): void {
    this.current ??= this.drain().finally(() => {
      this.current = undefined;
    });
  }

  private async drain(): Promise<void> {
    try {
      while (!this.stopping && (await this.runOnce()));
    } catch (error) {
      this.logger.error(`알림 발송 중단: ${errorCode(error, 'ERROR')}`);
    }
  }

  /** 1건 점유해 보내고 결과를 기록한다. 집을 알림이 없으면 false */
  async runOnce(): Promise<boolean> {
    await this.failExhausted();
    const row = await this.claim();
    if (!row) return false;
    try {
      await this.deliver(row);
    } catch (error) {
      // 코드 없는 오류(템플릿 버그 등)도 어느 알림에서 멈췄는지 남긴다. 주소·본문은 남기지 않음
      const name = error instanceof Error ? error.name : 'ERROR';
      this.logger.error(
        `알림 처리 중단 ${row.id} ${row.template}: ${errorCode(error, name)}`,
      );
      throw error;
    }
    return true;
  }

  /** 점유가 끝난 SENDING인데 이미 5번 시도했으면 FAILED (보낸 뒤 매번 죽는 알림을 멈춤) */
  private async failExhausted(): Promise<void> {
    const failed = await this.db
      .update(notifications)
      .set({ status: 'FAILED', lastError: 'LEASE_EXPIRED', leaseUntil: null })
      .where(
        and(
          eq(notifications.status, 'SENDING'),
          lt(notifications.leaseUntil, sql`now()`),
          gte(notifications.attempts, MAX_ATTEMPTS),
        ),
      )
      .returning({ id: notifications.id, template: notifications.template });
    for (const row of failed)
      this.logger.warn(
        `알림 발송 포기 ${row.id} ${row.template}: LEASE_EXPIRED`,
      );
  }

  /**
   * 재시도 시각이 된 PENDING 또는 점유가 끝난 SENDING 중 가장 오래된 1건. 집을 때 시도 +1, 새 토큰.
   * 보낼 알림만 담는 부분 인덱스(notifications_due_idx)를 탄다
   */
  private claim(): Promise<Claimed | undefined> {
    return this.db.transaction(async (tx) => {
      const [next] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            lt(notifications.attempts, MAX_ATTEMPTS),
            or(
              and(
                eq(notifications.status, 'PENDING'),
                or(
                  isNull(notifications.nextAttemptAt),
                  lte(notifications.nextAttemptAt, sql`now()`),
                ),
              ),
              and(
                eq(notifications.status, 'SENDING'),
                lt(notifications.leaseUntil, sql`now()`),
              ),
            ),
          ),
        )
        .orderBy(asc(notifications.createdAt), asc(notifications.id))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!next) return undefined;
      const sendToken = randomUUID();
      const [row] = await tx
        .update(notifications)
        .set({
          status: 'SENDING',
          attempts: sql`${notifications.attempts} + 1`,
          sendToken,
          leaseUntil: lease(),
        })
        .where(eq(notifications.id, next.id))
        .returning();
      return row && { ...row, sendToken };
    });
  }

  private async deliver(row: Claimed): Promise<void> {
    // 결과 기록·점유 연장은 내가 집은 그대로일 때만 (취소됐거나 다른 발송기가 다시 집었으면 0행)
    const mine =
      and(
        eq(notifications.id, row.id),
        eq(notifications.status, 'SENDING'),
        eq(notifications.sendToken, row.sendToken),
      ) ?? sql`false`; // and()의 타입이 undefined를 포함해서. 조건이 빠지면 표 전체를 바꾸므로 아무것도 안 바꾸게
    let mail: Mail | undefined;
    try {
      mail = await this.render(row);
    } catch (error) {
      // 참조 행·필수 값이 없을 때만 이 알림의 실패. DB 장애 등은 위로 올려 drain이 멈추고 원인을 남긴다
      if (error instanceof MissingFactError)
        return this.fail(row, mine, 'RENDER_FAILED');
      throw error;
    }
    // 모르는 종류도 재시도: 배포 중 새 버전이 만든 알림을 아직 이전 버전인 인스턴스가 먼저 집을 수 있다
    if (!mail) return this.fail(row, mine, 'UNKNOWN_TEMPLATE');
    try {
      mail = await this.attach(row, mail);
    } catch (error) {
      const code = `ATTACHMENT_FAILED ${errorCode(error, error instanceof Error ? error.name : 'ERROR')}`;
      if (row.attempts < ATTACH_TRIES) return this.fail(row, mine, code);
      this.logger.warn(`PDF 없이 보냄 ${row.id} ${row.template}: ${code}`);
    }
    // 종료 중이면 새로 보내지 않는다 → 점유가 끝난 뒤 다시 집힘 (보낸 뒤 DB가 닫혀 결과를 못 남기는 중복 방지)
    if (this.stopping) return;
    // 보내기 직전 점유 연장. 0행이면 보내지 않는다 (탈퇴로 취소됐거나 다른 발송기가 다시 집음)
    if (!(await this.record(row, mine, { leaseUntil: lease() }, '보내지 않음')))
      return;
    try {
      await withTimeout(this.mailer.send(mail), SEND_TIMEOUT_MS);
    } catch (error) {
      return this.fail(row, mine, errorCode(error));
    }
    await this.record(
      row,
      mine,
      {
        status: 'SENT',
        sentAt: sql`now()`,
        leaseUntil: null,
        lastError: null,
        nextAttemptAt: null,
      },
      '보냈지만 SENT로 기록하지 못함',
    );
  }

  /** 내가 집은 그대로일 때만 바꾼다. 0행이면(취소·다른 발송기가 다시 집음) 무엇을 못 했는지 경고하고 false */
  private async record(
    row: Notification,
    mine: SQL,
    set: PgUpdateSetSource<typeof notifications>,
    missed: string,
  ): Promise<boolean> {
    const [done] = await this.db
      .update(notifications)
      .set(set)
      .where(mine)
      .returning({ id: notifications.id });
    if (!done)
      this.logger.warn(
        `알림이 취소됐거나 점유를 잃음(${missed}) ${row.id} ${row.template}`,
      );
    return Boolean(done);
  }

  /** 시도 횟수는 집을 때 이미 셌다. 5번째면 FAILED(운영자 확인), 아니면 간격을 두고 다시 PENDING */
  private async fail(
    row: Notification,
    mine: SQL,
    code: string,
  ): Promise<void> {
    const last = row.attempts >= MAX_ATTEMPTS;
    const minutes = retryMinutes(row.attempts);
    const recorded = await this.record(
      row,
      mine,
      {
        status: last ? 'FAILED' : 'PENDING',
        lastError: code,
        leaseUntil: null,
        nextAttemptAt: last
          ? null
          : sql`now() + make_interval(mins => ${minutes})`,
      },
      '실패를 기록하지 못함',
    );
    if (recorded)
      this.logger.warn(
        `알림 발송 실패 ${row.id} ${row.template} 시도 ${row.attempts}: ${code}`,
      );
  }

  /** 견적서·주문서 PDF를 붙인다. 처음 보낼 때 만들어 저장하고, 재시도·재발송은 저장본을 그대로 보낸다 (ERD 7.4 첨부) */
  private async attach(row: Claimed, mail: Mail): Promise<Mail> {
    if (!ATTACHED[row.template]) return mail; // 붙이지 않는 종류는 저장본을 찾지도 않는다
    const doc = await this.storedDocument(row.id);
    const saved = doc ?? (await this.saveDocument(row));
    if (!saved) return mail;
    return {
      ...mail,
      attachments: [
        {
          filename: saved.fileName,
          content: saved.content,
          contentType: 'application/pdf',
        },
      ],
    };
  }

  private async storedDocument(notificationId: string, db: Db | Tx = this.db) {
    const [doc] = await db
      .select()
      .from(notificationDocuments)
      .where(eq(notificationDocuments.notificationId, notificationId));
    return doc;
  }

  /**
   * 내가 집은 알림 행을 공유 잠금한 채 저장한다: 탈퇴가 먼저 취소했으면 저장하지 않고(받는 분 이름이 든 파일),
   * 저장이 먼저면 탈퇴가 기다렸다가 지운다 (account-withdrawal.ts)
   */
  private async saveDocument(row: Claimed) {
    const pdf = await this.renderDocument(row);
    if (!pdf) return undefined;
    return this.db.transaction(async (tx) => {
      const [mine] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.id, row.id),
            eq(notifications.status, 'SENDING'),
            eq(notifications.sendToken, row.sendToken),
          ),
        )
        .for('share');
      if (!mine) return undefined; // 보내기 직전 확인(record)에서 걸러져 보내지 않는다
      await tx
        .insert(notificationDocuments)
        .values({
          notificationId: row.id,
          fileName: pdf.fileName,
          content: pdf.body,
        })
        .onConflictDoNothing();
      return this.storedDocument(row.id, tx);
    });
  }

  /** 붙일 문서가 없는 종류는 undefined. 승인·조정 뒤 견적이 다시 바뀌었으면 알린 리비전이 아니므로 붙이지 않는다 */
  private async renderDocument(row: Notification) {
    const kind = ATTACHED[row.template];
    if (kind === 'ORDER' && row.orderId)
      return OrderQueryService.documentPdf(this.db, this.config, row.orderId);
    if (kind !== 'QUOTE' || !row.quoteId) return undefined;
    const quoteId = row.quoteId;
    const quote = await this.db.transaction(
      async (tx) => {
        const [found] = await tx
          .select()
          .from(quotes)
          .where(eq(quotes.id, quoteId));
        if (found?.currentRevisionNo !== seqOf(row.dedupeKey)) return undefined;
        return readFinalizedQuote(tx, found);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!quote || !isIssuedQuote(quote)) return undefined;
    return QuoteService.documentPdf(this.db, this.config, quote);
  }

  /** 받는 주소는 알림을 만들 때 저장한 주소. 내용은 지금 DB 값으로 만든다. 모르는 종류면 undefined */
  async render(row: Notification): Promise<Mail | undefined> {
    const { template } = row;
    if (!hasTemplate(template)) return undefined; // 참조 행을 읽기 전에 (UNKNOWN_TEMPLATE로 기록되게)
    return notificationMail(
      template,
      row.recipientEmail,
      await this.facts(row),
      this.config.get('APP_ORIGIN', { infer: true }),
    );
  }

  private async facts(row: Notification): Promise<MailFacts> {
    if (row.quoteId) return this.quoteFacts(row, row.quoteId);
    if (!row.orderId) return {};
    const [order] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.id, row.orderId));
    if (!order) throw new MissingFactError('알림의 주문이 없습니다.');
    const facts: MailFacts = {
      orderNo: order.orderNo,
      amountKrw: order.totalKrw + order.vatKrw,
      refund: ['REFUND_REQUESTED', 'REFUNDED'].includes(order.paymentStatus),
    };
    if (row.dedupeKey.startsWith('PAYMENT:')) {
      const [payment] = await this.db
        .select({ amountKrw: payments.amountKrw })
        .from(payments)
        .where(
          and(
            eq(payments.id, paymentIdOf(row.dedupeKey)),
            eq(payments.orderId, order.id), // 다른 주문의 금액을 보내지 않게
          ),
        );
      if (!payment) throw new MissingFactError('알림의 결제 기록이 없습니다.');
      return { ...facts, amountKrw: payment.amountKrw };
    }
    const [event] = await this.db
      .select()
      .from(orderStatusEvents)
      .where(
        and(
          eq(orderStatusEvents.orderId, order.id),
          eq(orderStatusEvents.seq, seqOf(row.dedupeKey)),
        ),
      );
    if (!event) throw new MissingFactError('알림의 주문 이벤트가 없습니다.'); // 주문 알림은 이벤트와 같은 트랜잭션에서 생김
    if (event.remakeChargeKrw === null)
      return { ...facts, reason: event.reason };
    if (!event.remakeDueDate)
      throw new MissingFactError('추가 청구의 새 예상 납기가 없습니다.'); // CHECK로 막혀 있지만 빈 납기를 보내지 않게
    return {
      ...facts,
      reason: event.reason,
      remake: {
        chargeKrw: event.remakeChargeKrw,
        vatKrw: remakeVatKrw(event.remakeChargeKrw, order.vatRate),
        dueDate: event.remakeDueDate.toISOString().slice(0, 10),
      },
    };
  }

  private async quoteFacts(
    row: Notification,
    quoteId: string,
  ): Promise<MailFacts> {
    const [found] = await this.db
      .select({
        quoteNo: quotes.quoteNo,
        expiresAt: quotes.expiresAt,
        totalKrw: quoteRevisions.totalKrw,
        vatKrw: quoteRevisions.vatKrw,
        reason: reviewTasks.rejectionReason,
        changeReason: quoteRevisions.changeReason, // 운영자 조정 리비전
      })
      .from(quoteRevisions)
      .innerJoin(quotes, eq(quotes.id, quoteRevisions.quoteId))
      .leftJoin(
        reviewTasks,
        and(
          eq(reviewTasks.quoteRevisionId, quoteRevisions.id),
          eq(reviewTasks.status, 'REJECTED'),
        ),
      )
      .where(
        and(
          eq(quoteRevisions.quoteId, quoteId),
          eq(quoteRevisions.revisionNo, seqOf(row.dedupeKey)),
        ),
      );
    if (!found) throw new MissingFactError('알림의 견적 리비전이 없습니다.');
    return {
      quoteNo: found.quoteNo,
      expiresAt: found.expiresAt,
      // 가격 미정 리비전은 금액 없음 → 승인 메일만 RENDER_FAILED, 반려 메일은 그대로 나감
      ...(found.totalKrw !== null &&
        found.vatKrw !== null && { amountKrw: found.totalKrw + found.vatKrw }),
      reason: found.reason ?? found.changeReason,
    };
  }
}
