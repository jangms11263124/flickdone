import { isApiError } from '@/lib/api';

/**
 * 주문서 PDF를 받지 못한 까닭 (docs/api.md 7장 GET /orders/{orderNo}/pdf 에러)
 * - login: 401. 로그인이 끝났다(토큰 갱신도 실패)
 * - forbidden: 403. 이 주문서를 받을 권한이 없다
 * - notFound: 404. 없는 주문이거나 남의 주문이다
 * - failed: 연결 · 서버 오류. 다시 누르면 받을 수 있다
 */
export type OrderPdfError = 'login' | 'forbidden' | 'notFound' | 'failed';

export function orderPdfError(error: unknown): OrderPdfError {
  if (isApiError(error)) {
    if (error.status === 401) return 'login';
    if (error.status === 403) return 'forbidden';
    if (error.status === 404) return 'notFound';
  }
  return 'failed';
}

/** 화면 문구. 다시 눌러도 같은 결과인 login · forbidden · notFound는 다시 하라는 말을 하지 않는다 */
export const ORDER_PDF_ERROR_MESSAGE: Record<OrderPdfError, string> = {
  login: '로그인이 끝났어요. 다시 로그인한 뒤 주문서를 받아주세요.',
  forbidden: '이 주문서를 받을 권한이 없어요.',
  notFound: '주문서를 찾을 수 없어요. 주문 목록에서 다시 확인해주세요.',
  failed: '주문서 PDF를 받지 못했어요. 잠시 후 다시 받아주세요.',
};
