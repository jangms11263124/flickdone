import { describe, expect, it } from 'vitest';
import { orderDetail } from '@/features/orders/utils/test-order';
import { shouldAskRemakePayment, unpaidRemakeKrw } from './remake-payment';

const charge = (
  patch: Partial<ReturnType<typeof orderDetail>['remakeCharge']>,
) =>
  ({
    totalKrw: 30_000,
    vatKrw: 3_000,
    paidKrw: 0,
    pending: true,
    dueDate: '2026-11-20',
    ...patch,
  }) as const;

describe('미납 재제작 추가 청구', () => {
  it('공급가 + 부가세다', () => {
    expect(unpaidRemakeKrw({ remakeCharge: charge({}) })).toBe(33_000);
  });

  it('이미 입금된 재제작 대금은 뺀다(재제작이 여러 번일 때 남은 금액)', () => {
    expect(
      unpaidRemakeKrw({
        remakeCharge: charge({
          totalKrw: 70_000,
          vatKrw: 7_000,
          paidKrw: 33_000,
        }),
      }),
    ).toBe(44_000);
  });

  it('청구가 없거나 다 받았으면 0이다(음수로 내리지 않는다)', () => {
    expect(
      unpaidRemakeKrw({
        remakeCharge: charge({ totalKrw: 0, vatKrw: 0, pending: false }),
      }),
    ).toBe(0);
    expect(
      unpaidRemakeKrw({
        remakeCharge: charge({ paidKrw: 40_000, pending: false }),
      }),
    ).toBe(0);
  });
});

describe('재제작 추가 청구 입금 확인 버튼', () => {
  const ask = (
    status: Parameters<typeof shouldAskRemakePayment>[0]['status'],
    remakeCharge = charge({}),
    stale = false,
  ) => shouldAskRemakePayment({ status, remakeCharge }, stale);

  it.each(['REVIEWING', 'QUEUED', 'PRINTING', 'COMPLETED', 'SHIPPED'] as const)(
    '미납 청구가 있으면 %s 주문에도 보인다',
    (status) => {
      expect(ask(status)).toBe(true);
    },
  );

  it('미납 청구가 없으면 숨긴다', () => {
    expect(ask('QUEUED', charge({ pending: false, paidKrw: 33_000 }))).toBe(
      false,
    );
    expect(ask('PRINTING', orderDetail().remakeCharge)).toBe(false);
  });

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s 주문은 미납 청구가 있어도 숨긴다(서버 409)',
    (status) => {
      expect(ask(status)).toBe(false);
    },
  );

  it('주문 상세가 최신이 아니면 숨긴다', () => {
    expect(ask('QUEUED', charge({}), true)).toBe(false);
  });
});
