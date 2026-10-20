import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import type { orders } from '../db/schema';

/** 최초 제작 투입 정책. 출력 후 QUEUED 되돌림은 재제작 담당 분기다. */
export function assertInitialQueueTransition(
  order: Pick<typeof orders.$inferSelect, 'status' | 'paymentStatus'>,
): void {
  // 이미 제작 대기면 새 요청의 중복 이력만 남긴다. 결제나 시각을 다시 적용하지 않는다.
  if (order.status === 'QUEUED') return;
  if (order.status !== 'REVIEWING') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      '주문 검토 후 제작 대기로 전환할 수 있습니다',
    );
  }
  if (order.paymentStatus !== 'PAID') {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'PAYMENT_REQUIRED',
      '결제가 확인된 주문만 제작 대기로 전환할 수 있습니다',
    );
  }
}
