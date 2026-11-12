import { apiDownload, apiRequest, type DownloadedFile } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

type OrderDetailResponse = ApiResponse<'/orders/{orderNo}', 'get'>;
/** 회원(고객 · 직원) 응답. MES 응답은 금액 · 결제 칸이 없어 뺀다 (docs/order-api-guide.md 4장) */
export type OrderDetail = Extract<
  OrderDetailResponse,
  { chargeAmount: number }
>;
export type OrderItem = OrderDetail['items'][number];

export type OrderPaymentPage = ApiResponse<'/orders/{orderNo}/payments', 'get'>;
export type OrderPayment = OrderPaymentPage['items'][number];

/** GET /orders/{orderNo}/payments의 size 최대값 */
export const PAYMENT_PAGE_SIZE = 100;

/**
 * 주문 상세 (GET /orders/{orderNo}). 고객은 내 주문만 보이고 남의 주문은 404다.
 * 품목은 구매할 때 복사한 제작 지시 스냅샷이다. 가격은 다시 계산하지 않고 응답 그대로 쓴다
 */
export async function fetchOrderDetail(
  orderNo: string,
  signal?: AbortSignal,
): Promise<OrderDetail> {
  const order = await apiRequest<OrderDetailResponse>(
    `/orders/${encodeURIComponent(orderNo)}`,
    { signal },
  );
  if (!('chargeAmount' in order)) {
    throw new Error('금액이 없는 주문 상세 응답은 이 화면에서 쓰지 않습니다.');
  }
  return order;
}

/** 고른 주문 품목으로 작성 중 견적 한 장을 만든다. */
export function createRequoteFromOrder(
  orderNo: string,
  itemNos: string[],
  signal: AbortSignal,
) {
  type Path = '/orders/{orderNo}/reorder';
  const body: ApiRequestBody<Path, 'post'> = { itemNos };
  return apiRequest<ApiResponse<Path, 'post'>>(
    `/orders/${encodeURIComponent(orderNo)}/reorder`,
    { method: 'POST', body, signal },
  );
}

/**
 * 주문서 PDF (GET /orders/{orderNo}/pdf, P1). 고객 본인 · 운영자 · 관리자가 모든 상태(취소 · 반려 포함)에서 받을 수 있고,
 * 남의 주문은 404다. 파일 이름은 응답 헤더를 따르고, 헤더가 없으면 같은 규칙(order-{orderNo}.pdf, docs/api.md 7장)으로 짓는다
 */
export async function fetchOrderPdf(
  orderNo: string,
  signal?: AbortSignal,
): Promise<DownloadedFile & { fileName: string }> {
  const { blob, fileName } = await apiDownload(
    `/orders/${encodeURIComponent(orderNo)}/pdf`,
    { signal },
  );
  return { blob, fileName: fileName ?? `order-${orderNo}.pdf` };
}

/** 고객의 주문 취소는 사유 없이 CANCELLED 전이만 보낸다. */
export function cancelOrder(orderNo: string, idempotencyKey: string) {
  type Path = '/orders/{orderNo}/status-events';
  const body: ApiRequestBody<Path, 'post'> = { toStatus: 'CANCELLED' };
  return apiRequest<ApiResponse<Path, 'post'>>(
    `/orders/${encodeURIComponent(orderNo)}/status-events`,
    { method: 'POST', body, idempotencyKey },
  );
}

/**
 * 결제 · 환불 내역 (GET /orders/{orderNo}/payments). 발생 시각 최신순.
 * 100건(API 최대)씩 total까지 이어서 받아 쪽을 넘어가도 기록이 빠지지 않게 한다. 중간 쪽이 실패하면 일부만 내놓지 않고 오류를 던진다.
 */
export async function fetchOrderPayments(
  orderNo: string,
  signal?: AbortSignal,
): Promise<OrderPayment[]> {
  const payments: OrderPayment[] = [];
  for (let page = 1; ; page += 1) {
    const result = await apiRequest<OrderPaymentPage>(
      `/orders/${encodeURIComponent(orderNo)}/payments`,
      { query: { page, size: PAYMENT_PAGE_SIZE }, signal },
    );
    payments.push(...result.items);
    // 빈 쪽이 오면 total이 어긋나도 멈춘다.
    if (result.items.length === 0 || payments.length >= result.total) break;
  }
  return payments;
}
