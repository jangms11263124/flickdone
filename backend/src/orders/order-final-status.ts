import type { orderStatus } from '../db/schema';

type Status = (typeof orderStatus.enumValues)[number];

/** 끝난 주문 (출고·취소·반려). 다시 열리지 않는다(재제작 되돌림도 끝나기 전에만) → 상태 전이와 탈퇴 가능 판단이 같이 쓴다 */
export const FINAL_ORDER_STATUSES = [
  'SHIPPED',
  'CANCELLED',
  'REJECTED',
] as const satisfies readonly Status[];
