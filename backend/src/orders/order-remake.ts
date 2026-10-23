import { and, eq, sql } from 'drizzle-orm';
import Decimal from 'decimal.js';
import type { Tx } from '../common/idempotency.service';
import { orders, payments } from '../db/schema';

type Order = typeof orders.$inferSelect;

/** 미납 재제작 청구 = 청구 누계 + 부가세 누계 − 재제작 입금 합 (ERD 6.6) */
export async function unpaidRemakeKrw(
  tx: Tx,
  order: Pick<Order, 'id' | 'remakeChargeKrw' | 'remakeChargeVatKrw'>,
): Promise<number> {
  const billed = order.remakeChargeKrw + order.remakeChargeVatKrw;
  if (billed === 0) return 0;
  const [paid] = await tx
    .select({
      total: sql<string>`coalesce(sum(${payments.amountKrw}), 0)::text`,
    })
    .from(payments)
    .where(
      and(
        eq(payments.orderId, order.id),
        eq(payments.kind, 'PAYMENT'),
        eq(payments.purpose, 'REMAKE'),
        eq(payments.status, 'SUCCEEDED'),
      ),
    );
  return billed - Number(paid?.total ?? 0);
}

/** 부가세 = 원(공급가 × 부가세율), 0.5 이상 올림 (pricing-formula 17번과 같은 방식) */
export function remakeVatKrw(chargeKrw: number, vatRate: string): number {
  return new Decimal(chargeKrw)
    .mul(vatRate)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}
