import { ApiError } from '../common/api-error';
import { orderStatus } from '../db/schema';
import { assertReviewTransition } from './order-status.service';

describe('주문 검토 전이 정책', () => {
  it.each(['RECEIVED', 'REVIEWING'] as const)(
    '%s는 적용 또는 중복 기록 가능',
    (status) => {
      expect(() => assertReviewTransition(status)).not.toThrow();
    },
  );

  it.each(
    orderStatus.enumValues.filter(
      (status) => !['RECEIVED', 'REVIEWING'].includes(status),
    ),
  )('%s에서 검토로 돌아갈 수 없다', (status) => {
    try {
      assertReviewTransition(status);
      throw new Error('허용되면 안 되는 전이');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        status: 409,
        code: 'INVALID_STATUS_TRANSITION',
        replayable: false,
      });
    }
  });
});
