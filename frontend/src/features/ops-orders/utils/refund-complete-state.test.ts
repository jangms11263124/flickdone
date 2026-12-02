import { describe, expect, it } from 'vitest';
import type { OrderPayment } from '@/features/orders/api/order-detail-api';
import { orderPayment } from '@/features/orders/utils/test-order';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { paidOrderAmount, shouldRecordRefund } from './refund-complete-state';

const ready = (data: OrderPayment[]): AsyncResource<OrderPayment[]> => ({
  status: 'ready',
  data,
  stale: false,
});
const pending = { paymentStatus: 'REFUND_REQUESTED' } as const;
const refund = (patch: Partial<OrderPayment> = {}) =>
  orderPayment({ kind: 'REFUND', ...patch });

describe('환불 완료를 기록할 수 있는 주문', () => {
  it('환불 대기이고 최신이며 환불 기록이 없으면 기록할 수 있다', () => {
    expect(shouldRecordRefund(pending, ready([orderPayment()]), false)).toBe(
      true,
    );
  });

  it('결제 내역을 받는 중이어도 환불 대기면 기록할 수 있다(상세가 기준)', () => {
    expect(shouldRecordRefund(pending, { status: 'loading' }, false)).toBe(
      true,
    );
  });

  it.each(['UNPAID', 'PAID', 'REFUNDED'] as const)(
    '결제 상태 %s 주문은 기록할 수 없다',
    (paymentStatus) => {
      expect(shouldRecordRefund({ paymentStatus }, ready([]), false)).toBe(
        false,
      );
    },
  );

  it('상세가 최신이 아니면 기록할 수 없다', () => {
    expect(shouldRecordRefund(pending, ready([]), true)).toBe(false);
  });

  it('성공한 주문 대금 환불이 있으면 기록할 수 없고, 실패한 환불 · 재제작 환불은 무시한다', () => {
    expect(shouldRecordRefund(pending, ready([refund()]), false)).toBe(false);
    expect(
      shouldRecordRefund(
        pending,
        ready([
          refund({ status: 'FAILED' }),
          refund({ purpose: 'REMAKE' }),
          orderPayment(),
        ]),
        false,
      ),
    ).toBe(true);
  });
});

describe('환불할 금액', () => {
  it('성공한 주문 대금 결제가 하나면 그 금액이다', () => {
    expect(
      paidOrderAmount(
        ready([
          orderPayment({ amountKrw: 500 }),
          orderPayment({ status: 'FAILED', amountKrw: 1 }),
          orderPayment({ purpose: 'REMAKE', amountKrw: 2 }),
        ]),
      ),
    ).toBe(500);
  });

  it('없거나 둘 이상이거나 아직 못 받았으면 null이다', () => {
    expect(paidOrderAmount(ready([]))).toBeNull();
    expect(
      paidOrderAmount(ready([orderPayment(), orderPayment({ amountKrw: 2 })])),
    ).toBeNull();
    expect(paidOrderAmount({ status: 'loading' })).toBeNull();
  });
});
