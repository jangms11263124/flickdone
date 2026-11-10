import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';

type Path = '/orders/{orderNo}/reorder';

/**
 * 주문의 모든 품목을 같은 파일로 작성 중 견적 한 장에 담는다 (POST /orders/{orderNo}/reorder, P1).
 * 본문을 보내지 않으면 전 품목이다. 목록에는 품목이 없어 품목 고르기는 07 주문 상세가 맡는다 (docs/api.md 7장)
 */
export function requoteWholeOrder(orderNo: string, signal: AbortSignal) {
  return apiRequest<ApiResponse<Path, 'post'>>(
    `/orders/${encodeURIComponent(orderNo)}/reorder`,
    { method: 'POST', signal },
  );
}
