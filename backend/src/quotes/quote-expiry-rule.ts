import { sql } from 'drizzle-orm';
import { quotes } from '../db/schema';

// 견적 만료 규칙 (ERD 4.17). 주문 생성도 가져오므로 스키마 말고는 아무것도 가져오지 않는다 (모듈 순환 방지)

/** 만료 작업이 아직 돌지 않았어도 기한이 지났거나 없는 QUOTED는 만료로 본다 */
export const isQuoteExpired = (
  quote: Pick<typeof quotes.$inferSelect, 'status' | 'expiresAt'>,
  now: Date,
) =>
  quote.status === 'EXPIRED' ||
  (quote.status === 'QUOTED' && (!quote.expiresAt || quote.expiresAt <= now));

/** isQuoteExpired의 SQL (목록 상태·만료 작업). 어디에 끼워도 뜻이 같게 괄호로 감싼다 */
export const quotedPastExpiry = sql`(${quotes.status} = 'QUOTED' AND (${quotes.expiresAt} IS NULL OR ${quotes.expiresAt} <= now()))`;
