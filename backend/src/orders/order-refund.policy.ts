import { HttpStatus } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { orders, payments } from '../db/schema';

type Order = typeof orders.$inferSelect;

/** 주문 잠금 아래 실제 성공한 주문 대금과 비교한다. 재제작 추가 청구는 별도 목적이다. */
export async function assertRefundAllowed(
  tx: Tx,
  order: Order,
  amountKrw: number,
) {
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
