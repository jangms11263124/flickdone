import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** 견적 하나에 넣을 수 있는 품목 수 (docs/api.md POST /quotes "품목 0~99개") */
export const MAX_QUOTE_ITEMS = 99;

export type CreateQuoteRequest = ApiRequestBody<'/quotes', 'post'>;
export type DraftQuote = ApiResponse<'/quotes', 'post'>;

/** 견적 작성 시작 → DRAFT (POST /quotes). 품목은 올린 파일 순서대로 */
export function createQuote(
  body: CreateQuoteRequest,
  signal?: AbortSignal,
): Promise<DraftQuote> {
  return apiRequest<DraftQuote>('/quotes', { method: 'POST', body, signal });
}
