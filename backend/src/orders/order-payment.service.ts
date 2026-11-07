import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { assertActiveActor, lockActor } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import { IdempotencyService } from '../common/idempotency.service';
import type { IdempotentResponse, Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { parseBody } from '../common/validation';
import { DRIZZLE } from '../db/drizzle.module';
import type { Db } from '../db/drizzle.module';
import { notifications, orders, payments, users } from '../db/schema';
import { OrderAuthentication } from './order-authentication';
import type { OrderActor } from './order-authentication';
import { orderPaymentSchema } from './order-payment.schema';
import { OrderStatusService } from './order-status.service';
import { unpaidRemakeKrw } from './order-remake';
import { assertRefundAllowed } from './order-refund.policy';
import { orderRefundSchema } from './order-refund.schema';
import type { OrderRefundCompleted } from './order-refund.schema';
import type {
  ConfirmOrderPayment,
  OrderPaymentConfirmed,
} from './order-payment.schema';

type Order = typeof orders.$inferSelect;

function assertNotEnded(order: Pick<Order, 'status'>) {
  if (order.status === 'CANCELLED' || order.status === 'REJECTED') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      '취소·반려된 주문의 입금을 확인할 수 없습니다',
    );
  }
}

/** 재제작 추가 청구 입금: 금액은 미납 추가 청구(공급가 + 부가세)와 같아야 한다 (api.md 8장) */
function assertRemakePaymentAllowed(
  order: Pick<Order, 'status'>,
  amountKrw: number,
  unpaidKrw: number,
) {
  assertNotEnded(order);
  if (unpaidKrw <= 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'PAYMENT_ALREADY_CONFIRMED',
      '미납 재제작 청구가 없습니다',
    );
  }
  if (amountKrw !== unpaidKrw) {
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'PAYMENT_AMOUNT_MISMATCH',
      '입금액이 미납 재제작 청구와 다릅니다',
    );
  }
}

export function assertOrderPaymentAllowed(
  order: Pick<Order, 'status' | 'paymentStatus' | 'totalKrw' | 'vatKrw'>,
  amountKrw: number,
) {
  assertNotEnded(order);
  if (order.paymentStatus !== 'UNPAID') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'PAYMENT_ALREADY_CONFIRMED',
      '이미 결제가 확인된 주문입니다',
    );
  }
  const chargeAmount = order.totalKrw + order.vatKrw;
  if (
    !Number.isSafeInteger(order.totalKrw) ||
    !Number.isSafeInteger(order.vatKrw) ||
    !Number.isSafeInteger(chargeAmount)
  ) {
    throw new TypeError('주문의 청구 금액을 안전하게 처리할 수 없습니다.');
  }
  if (amountKrw !== chargeAmount) {
    // 주문 데이터에 따라 달라지는 오류이므로 멱등성 응답으로 저장하지 않는다.
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'PAYMENT_AMOUNT_MISMATCH',
      '입금액이 주문의 부가세 포함 청구 금액과 다릅니다',
    );
  }
}

type ManualPaymentRecord = Omit<ConfirmOrderPayment, 'paidAt'> & {
  kind: 'PAYMENT' | 'REFUND';
  occurredAt: string;
};

@Injectable()
export class OrderPaymentService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
    private readonly idempotency: IdempotencyService,
    private readonly statuses: OrderStatusService,
  ) {}

  confirm(request: Request, orderNo: string, body: unknown) {
    return this.execute(
      request,
      orderNo,
      body,
      orderPaymentSchema,
      '결제 확인 권한이 없습니다',
      async (tx, order, actor, command): Promise<OrderPaymentConfirmed> => {
        if (command.purpose === 'REMAKE')
          assertRemakePaymentAllowed(
            order,
            command.amountKrw,
            await unpaidRemakeKrw(tx, order),
          );
        else assertOrderPaymentAllowed(order, command.amountKrw);
        const { occurredAt, ...record } = await this.recordManualPayment(
          tx,
          order,
          actor,
          { ...command, kind: 'PAYMENT', occurredAt: command.paidAt },
        );
        // 재제작 입금은 이미 출력을 시작한 주문이라 자동 투입 대상이 아니다
        const status =
          command.purpose === 'ORDER'
            ? await this.statuses.queueAfterPayment(tx, order)
            : record.status;
        return { ...record, status, paymentStatus: 'PAID', paidAt: occurredAt };
      },
    );
  }

  completeRefund(request: Request, orderNo: string, body: unknown) {
    return this.execute(
      request,
      orderNo,
      body,
      orderRefundSchema,
      '환불 완료 기록 권한이 없습니다',
      async (tx, order, actor, command): Promise<OrderRefundCompleted> => {
        await assertRefundAllowed(tx, order, command.amountKrw);
        const { occurredAt, ...record } = await this.recordManualPayment(
          tx,
          order,
          actor,
          {
            ...command,
            kind: 'REFUND',
            purpose: 'ORDER',
            occurredAt: command.refundedAt,
          },
        );
        return { ...record, paymentStatus: 'REFUNDED', refundedAt: occurredAt };
      },
    );
  }

  /** 인증·권한·주문 존재 → 멱등성 → 본문 → 계정·주문 잠금 순서를 공유한다. */
  private async execute<S extends z.ZodType>(
    request: Request,
    orderNo: string,
    body: unknown,
    schema: S,
    forbiddenMessage: string,
    work: (
      tx: Tx,
      order: Order,
      actor: OrderActor,
      command: z.infer<S>,
    ) => Promise<unknown>,
  ): Promise<IdempotentResponse> {
    const actor = await this.authentication.authenticate(request);
    const [account] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, actor.userId));
    // 캐시된 성공 응답도 현재 계정·권한을 통과해야 받을 수 있다.
    assertActiveActor(account, actor);
    if (actor.role !== 'OPERATOR' && actor.role !== 'ADMIN') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', forbiddenMessage);
    }
    const [target] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.orderNo, orderNo));
    if (!target) throw notFound();
    return this.idempotency.execute(
      {
        scope: { type: 'USER', id: actor.userId },
        key: request.get('Idempotency-Key'),
        required: false,
        method: request.method,
        path: request.path,
        body,
      },
      async (tx) => {
        const command = parseBody(schema, body);
        await lockActor(
          tx,
          {
            id: actor.userId,
            role: actor.role,
            tokenVersion: actor.tokenVersion,
          },
          '인증이 필요합니다',
        );
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, target.id))
          .for('update');
        if (!order) throw notFound();
        return {
          status: HttpStatus.CREATED,
          body: await work(tx, order, actor, command),
        };
      },
    );
  }

  /** 결제·재제작 입금·환불 모두 원장 행·결제 상태·알림을 같은 트랜잭션에 저장한다. */
  private async recordManualPayment(
    tx: Tx,
    order: Order,
    actor: OrderActor,
    command: ManualPaymentRecord,
  ) {
    const [customer] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, order.customerId));
    if (!customer) throw new Error('주문의 고객 정보를 찾을 수 없습니다.');
    const clock = await tx.execute<{ now: string }>(
      sql`SELECT clock_timestamp()::text AS now`,
    );
    const timestamp = clock.rows[0]?.now;
    if (!timestamp) throw new Error('DB 시각을 확인할 수 없습니다.');
    const now = new Date(timestamp);
    const paymentId = uuidv7();
    const occurredAt = new Date(command.occurredAt);
    await tx.insert(payments).values({
      id: paymentId,
      orderId: order.id,
      kind: command.kind,
      purpose: command.purpose,
      provider: 'MANUAL',
      status: 'SUCCEEDED',
      amountKrw: command.amountKrw,
      currency: order.currency,
      method: command.method,
      memo: command.memo ?? null,
      confirmedBy: actor.userId,
      occurredAt,
      createdAt: now,
    });
    const refund = command.kind === 'REFUND';
    const remake = command.purpose === 'REMAKE';
    const paymentStatus = refund ? 'REFUNDED' : 'PAID';
    // 재제작 입금은 주문 대금의 결제 상태를 바꾸지 않는다.
    await tx
      .update(orders)
      .set({ ...(remake ? {} : { paymentStatus }), updatedAt: now })
      .where(eq(orders.id, order.id));
    let template = 'PAYMENT_CONFIRMED';
    if (refund) template = 'REFUND_COMPLETED';
    else if (remake) template = 'REMAKE_PAYMENT_CONFIRMED';
    await tx.insert(notifications).values({
      id: uuidv7(),
      userId: order.customerId,
      orderId: order.id,
      channel: 'EMAIL',
      template,
      recipientEmail: customer.email,
      // ERD 7.4: 결제·환불 모두 PAYMENT:<payments.id>로 중복 발송을 막는다.
      dedupeKey: `PAYMENT:${paymentId}`,
      status: 'PENDING',
    });
    return {
      orderNo: order.orderNo,
      status: order.status,
      currency: order.currency,
      amountKrw: command.amountKrw,
      method: command.method,
      occurredAt: occurredAt.toISOString(),
      confirmedAt: now.toISOString(),
    };
  }
}

function notFound() {
  return new ApiError(
    HttpStatus.NOT_FOUND,
    'NOT_FOUND',
    '주문을 찾을 수 없습니다',
  );
}
