import { ApiError } from '../common/api-error';
import { orderStatus, paymentStatus } from '../db/schema';
import { assertInitialQueueTransition } from './order-queue.policy';

describe('최초 제작 대기 전환 정책', () => {
  it('결제된 검토 주문을 허용한다', () => {
    expect(() =>
      assertInitialQueueTransition({
        status: 'REVIEWING',
        paymentStatus: 'PAID',
      }),
    ).not.toThrow();
  });

  it.each(paymentStatus.enumValues.filter((payment) => payment !== 'PAID'))(
    '%s는 PAYMENT_REQUIRED',
    (payment) => {
      expect(() =>
        assertInitialQueueTransition({
          status: 'REVIEWING',
          paymentStatus: payment,
        }),
      ).toThrow(ApiError);
      try {
        assertInitialQueueTransition({
          status: 'REVIEWING',
          paymentStatus: payment,
        });
      } catch (error) {
        expect(error).toMatchObject({
          status: 409,
          code: 'PAYMENT_REQUIRED',
          replayable: false,
        });
      }
    },
  );

  it.each(paymentStatus.enumValues)(
    '제작 대기 상태의 %s는 재적용 없이 중복 기록 가능',
    (payment) => {
      expect(() =>
        assertInitialQueueTransition({
          status: 'QUEUED',
          paymentStatus: payment,
        }),
      ).not.toThrow();
    },
  );

  it.each(
    orderStatus.enumValues.filter(
      (status) => !['REVIEWING', 'QUEUED'].includes(status),
    ),
  )('%s는 최초 제작 투입의 시작 상태가 아니다', (status) => {
    try {
      assertInitialQueueTransition({ status, paymentStatus: 'PAID' });
      throw new Error('허용되면 안 되는 최초 투입');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        status: 409,
        code: 'INVALID_STATUS_TRANSITION',
      });
    }
  });
});
