import { isApiError } from '@/lib/api';
import type { QuoteSheet } from '../api/quote-sheet-api';

/**
 * 견적서 PDF를 받을 수 있는 견적: 가격이 확정된 QUOTED · ACCEPTED · EXPIRED이고 금액이 빠진 품목이 없다.
 * 그 밖은 서버가 409 QUOTE_PDF_UNAVAILABLE로 거절하니 버튼을 두지 않는다 (docs/api.md 5장 리비전 조회 · PDF)
 */
export function canDownloadQuotePdf(
  quote: Pick<QuoteSheet, 'status' | 'summary'>,
): boolean {
  const priced =
    quote.status === 'QUOTED' ||
    quote.status === 'ACCEPTED' ||
    quote.status === 'EXPIRED';
  return priced && !quote.summary.partial;
}

/**
 * 견적서 PDF를 받지 못한 까닭
 * - unavailable: 409. 그사이 견적 상태가 바뀌었다(다른 창에서 조건을 바꿔 검토로 넘어감 등)
 * - notFound: 404 · 비회원 세션 없음. 이 견적에 더는 닿을 수 없다
 * - failed: 연결 · 서버 오류. 다시 누르면 받을 수 있다
 */
export type QuotePdfError = 'unavailable' | 'notFound' | 'failed';

export function quotePdfError(error: unknown): QuotePdfError {
  if (isApiError(error, 'QUOTE_PDF_UNAVAILABLE')) return 'unavailable';
  if (
    isApiError(error, 'NOT_FOUND') ||
    isApiError(error, 'GUEST_SESSION_REQUIRED')
  ) {
    return 'notFound';
  }
  return 'failed';
}

/** 화면 문구. unavailable · notFound는 옆에 '견적서 다시 불러오기'를 둔다 */
export const QUOTE_PDF_ERROR_MESSAGE: Record<QuotePdfError, string> = {
  unavailable: '지금은 견적서 PDF를 받을 수 없어요.',
  notFound: '견적서를 찾을 수 없어요.',
  failed: '견적서 PDF를 받지 못했어요. 잠시 후 다시 받아주세요.',
};
