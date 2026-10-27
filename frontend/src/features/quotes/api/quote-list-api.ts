import { apiRequest } from '@/lib/api';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

export type QuoteListQuery = ApiQuery<'/quotes', 'get'>;
export type QuoteListPage = ApiResponse<'/quotes', 'get'>;

/**
 * 내 견적 목록 (GET /quotes). 버린 견적은 빼고 최신 생성순.
 * `status`로 상태 하나만 고른다 (예: 만들던 견적 수 = `{ status: 'DRAFT', size: 1 }`의 `total`, docs/api.md)
 */
export function fetchQuotes(
  query: QuoteListQuery = {},
  signal?: AbortSignal,
): Promise<QuoteListPage> {
  return apiRequest<QuoteListPage>('/quotes', { query, signal });
}
