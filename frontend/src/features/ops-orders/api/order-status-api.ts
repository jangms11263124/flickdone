import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

type StatusPath = '/orders/{orderNo}/status-events';

export type ChangeOrderStatusRequest = ApiRequestBody<StatusPath, 'post'>;
export type ChangedOrderStatus = ApiResponse<StatusPath, 'post'>;

/**
 * 이 화면이 보내는 전이: 검토 시작(RECEIVED→REVIEWING, 66), 최초 제작 대기(REVIEWING→QUEUED, 결제 완료만, 66),
 * 출력 시작(QUEUED→PRINTING)·제작 완료(→COMPLETED)·출고(→SHIPPED) (67).
 * 반려 · 취소(68)와 재제작 되돌림(70)은 사유 · 귀책이 필요해 다른 요청이다.
 */
export type StatusTarget = Extract<
  ChangeOrderStatusRequest['toStatus'],
  'REVIEWING' | 'QUEUED' | 'PRINTING' | 'COMPLETED' | 'SHIPPED'
>;

/**
 * 주문 상태 바꾸기 (POST /orders/{orderNo}/status-events). 운영자 · 관리자의 검토 시작 · 제작 대기 전환 · 출력 · 제작 완료 · 출고.
 * 상태는 주문 단위다. 서버가 허용 전이와 결제 여부를 다시 판정하고, 이미 그 상태면 `200 applied:false(DUPLICATE)`로 기록만 한다.
 * 같은 요청을 다시 보낼 때는 같은 Idempotency-Key를 넘겨, 응답을 못 받은 요청이 두 번 기록되지 않게 한다.
 */
export function changeOrderStatus(
  orderNo: string,
  toStatus: StatusTarget,
  idempotencyKey: string,
): Promise<ChangedOrderStatus> {
  const body: ChangeOrderStatusRequest = { toStatus };
  return apiRequest<ChangedOrderStatus>(
    `/orders/${encodeURIComponent(orderNo)}/status-events`,
    { method: 'POST', body, idempotencyKey },
  );
}
