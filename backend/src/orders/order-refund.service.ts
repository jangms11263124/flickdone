import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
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
import { orderRefundSchema } from './order-refund.schema';
import type {
  CompleteOrderRefund,
  OrderRefundCompleted,
} from './order-refund.schema';

type Account = typeof users.$inferSelect;
type Order = typeof orders.$inferSelect;

function assertActiveActor(account: Account | undefined, actor: OrderActor) {
  if (
    account?.status !== 'ACTIVE' ||
    account.deletedAt ||
    account.role !== actor.role ||
    account.tokenVersion !== actor.tokenVersion
  ) {
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      'UNAUTHORIZED',
      '인증이 필요합니다',
    );
  }
}

/** 주문 잠금 아래 실제 성공한 주문 대금과 비교한다. 재제작 추가 청구는 별도 목적이다. */
async function assertRefundAllowed(tx: Tx, order: Order, amountKrw: number) {
  if (order.paymentStatus !== 'REFUND_REQUESTED') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'REFUND_NOT_PENDING',
      '환불 대기 중인 주문이 아닙니다',
    );
  }
  const paid = await tx
    .select({ amountKrw: payments.amountKrw, currency: payments.currency })
    .from(payments)
    .where(
      and(
        eq(payments.orderId, order.id),
        eq(payments.kind, 'PAYMENT'),
        eq(payments.purpose, 'ORDER'),
        eq(payments.status, 'SUCCEEDED'),
      ),
    );
  const payment = paid[0];
  // 상태만 PAID로 바뀐 불완전한 데이터로 환불을 만들어서는 안 된다.
  if (
    paid.length !== 1 ||
    !payment ||
    !Number.isSafeInteger(payment.amountKrw) ||
    payment.amountKrw <= 0 ||
    payment.currency !== order.currency
  ) {
    throw new Error('주문의 결제 기록을 안전하게 확인할 수 없습니다.');
  }
  if (amountKrw !== payment.amountKrw) {
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'PAYMENT_AMOUNT_MISMATCH',
      '환불액이 실제 결제 금액과 다릅니다',
    );
  }
}

@Injectable()
export class OrderRefundService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly authentication: OrderAuthentication,
    private readonly idempotency: IdempotencyService,
  ) {}

  async complete(
    request: Request,
    orderNo: string,
    body: unknown,
  ): Promise<IdempotentResponse> {
    const actor = await this.authentication.authenticate(request);
    const [account] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, actor.userId));
    // 캐시된 성공 응답도 현재 계정·권한을 통과해야 받을 수 있다.
    assertActiveActor(account, actor);
    if (actor.role !== 'OPERATOR' && actor.role !== 'ADMIN') {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        '환불 완료 기록 권한이 없습니다',
      );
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
        const command = parseBody(orderRefundSchema, body);
        const [lockedAccount] = await tx
          .select()
          .from(users)
          .where(eq(users.id, actor.userId))
          .for('share');
        assertActiveActor(lockedAccount, actor);
        const [order] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, target.id))
          .for('update');
        if (!order) throw notFound();
        await assertRefundAllowed(tx, order, command.amountKrw);
        return {
          status: HttpStatus.CREATED,
          body: await this.recordRefund(tx, order, actor, command),
        };
      },
    );
  }

  private async recordRefund(
    tx: Tx,
    order: Order,
    actor: OrderActor,
    command: CompleteOrderRefund,
  ): Promise<OrderRefundCompleted> {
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
    const refundId = uuidv7();
    const refundedAt = new Date(command.refundedAt);
    await tx.insert(payments).values({
      id: refundId,
      orderId: order.id,
      kind: 'REFUND',
      purpose: 'ORDER',
      provider: 'MANUAL',
      status: 'SUCCEEDED',
      amountKrw: command.amountKrw,
      currency: order.currency,
      method: command.method,
      memo: command.memo ?? null,
      confirmedBy: actor.userId,
      occurredAt: refundedAt,
      createdAt: now,
    });
    await tx
      .update(orders)
      .set({ paymentStatus: 'REFUNDED', updatedAt: now })
      .where(eq(orders.id, order.id));
    await tx.insert(notifications).values({
      id: uuidv7(),
      userId: order.customerId,
      orderId: order.id,
      channel: 'EMAIL',
      template: 'REFUND_COMPLETED',
      recipientEmail: customer.email,
      // ERD 7.4: 결제·환불 행 모두 PAYMENT:<payments.id>로 중복 발송을 막는다.
      dedupeKey: `PAYMENT:${refundId}`,
      status: 'PENDING',
    });
    return {
      orderNo: order.orderNo,
      status: order.status,
      paymentStatus: 'REFUNDED',
      currency: order.currency,
      amountKrw: command.amountKrw,
      method: command.method,
      refundedAt: refundedAt.toISOString(),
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
