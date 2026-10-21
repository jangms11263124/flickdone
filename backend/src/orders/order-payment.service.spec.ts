import { ApiError, toErrorResponse } from '../common/api-error';
import { assertOrderPaymentAllowed } from './order-payment.service';

function expectRejected(run: () => void, status: number, code: string) {
  expect(run).toThrow(ApiError);
  try {
    run();
  } catch (error: unknown) {
    expect(error).toMatchObject({ status, code, replayable: false });
  }
}

describe('수동 주문 대금 확인 정책', () => {
  const order = {
    status: 'RECEIVED' as const,
    paymentStatus: 'UNPAID' as const,
    totalKrw: 27000,
    vatKrw: 2700,
  };

  it.each(['RECEIVED', 'REVIEWING'] as const)(
    '%s의 정확한 부가세 포함 청구액을 허용한다',
    (status) => {
      expect(() =>
        assertOrderPaymentAllowed({ ...order, status }, 29700),
      ).not.toThrow();
    },
  );

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s에서는 미결제여도 결제를 확인하지 않는다',
    (status) => {
      expectRejected(
        () => assertOrderPaymentAllowed({ ...order, status }, 29700),
        409,
        'INVALID_STATUS_TRANSITION',
      );
    },
  );

  it.each(['PAID', 'REFUND_REQUESTED', 'REFUNDED'] as const)(
    '%s를 PAID로 덮어쓰지 않는다',
    (paymentStatus) => {
      expectRejected(
        () => assertOrderPaymentAllowed({ ...order, paymentStatus }, 29700),
        409,
        'PAYMENT_ALREADY_CONFIRMED',
      );
    },
  );

  it.each([29699, 29701, 27000])(
    '%i원은 상태 의존 금액 불일치 오류다',
    (amount) => {
      expectRejected(
        () => assertOrderPaymentAllowed(order, amount),
        400,
        'PAYMENT_AMOUNT_MISMATCH',
      );
    },
  );

  it.each([
    { totalKrw: Number.MAX_SAFE_INTEGER + 1, vatKrw: 0 },
    { totalKrw: 0, vatKrw: Number.MAX_SAFE_INTEGER + 1 },
    { totalKrw: Number.MAX_SAFE_INTEGER, vatKrw: 1 },
  ])('안전한 정수가 아닌 원본·합계는 내부 오류로 차단한다: %j', (money) => {
    const run = () => assertOrderPaymentAllowed({ ...order, ...money }, 29700);
    expect(run).toThrow(TypeError);
    try {
      run();
    } catch (error: unknown) {
      expect(toErrorResponse(error)).toEqual({
        status: 500,
        body: {
          error: {
            code: 'INTERNAL_ERROR',
            message: '서버 오류가 발생했습니다',
            details: {},
          },
        },
      });
    }
  });
});
