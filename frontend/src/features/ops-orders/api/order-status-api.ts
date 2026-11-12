import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

type StatusPath = '/orders/{orderNo}/status-events';

export type ChangeOrderStatusRequest = ApiRequestBody<StatusPath, 'post'>;
export type ChangedOrderStatus = ApiResponse<StatusPath, 'post'>;

export type ProgressTarget = Extract<
  ChangeOrderStatusRequest['toStatus'],
  'REVIEWING' | 'QUEUED' | 'PRINTING' | 'COMPLETED' | 'SHIPPED'
>;
export type ClosingTarget = Extract<
  ChangeOrderStatusRequest['toStatus'],
  'REJECTED' | 'CANCELLED'
>;
export type StatusTarget = ProgressTarget | ClosingTarget;

/** 재제작 되돌림(PRINTING · COMPLETED → QUEUED). 귀책과 사유가 필수이고, 청구액은 고객 귀책일 때만 보낸다 (docs/api.md 7장) */
export type OpsRemake = {
  toStatus: 'QUEUED';
  reason: string;
  fault: NonNullable<ChangeOrderStatusRequest['fault']>;
  /** 재제작할 품목의 전체 번호. 생략하면 전 품목 */
  itemNos?: string[];
  /** 고객 귀책 추가 청구 공급가(원). 생략하면 서버가 재제작 품목 합계로 정한다 */
  remakeChargeKrw?: number;
};

export type OpsStatusChange =
  | { toStatus: Exclude<StatusTarget, 'REJECTED'>; reason?: never }
  | { toStatus: 'REJECTED'; reason: string }
  | OpsRemake;

/**
 * 운영자 · 관리자 주문 상태 바꾸기 (POST /orders/{orderNo}/status-events).
 * 상태는 주문 단위다. 서버가 허용 전이와 결제 여부를 다시 판정하고, 이미 그 상태면 `200 applied:false(DUPLICATE)`로 기록만 한다.
 * 같은 요청을 다시 보낼 때는 같은 Idempotency-Key를 넘겨, 응답을 못 받은 요청이 두 번 기록되지 않게 한다.
 */
export function changeOrderStatus(
  orderNo: string,
  body: OpsStatusChange,
  idempotencyKey: string,
): Promise<ChangedOrderStatus> {
  return apiRequest<ChangedOrderStatus>(
    `/orders/${encodeURIComponent(orderNo)}/status-events`,
    { method: 'POST', body, idempotencyKey },
  );
}
