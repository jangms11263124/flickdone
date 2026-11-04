import { sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';

/**
 * 견적에 고객이 쓴 글을 비운다 (docs/erd.md 4.7·5.11 탈퇴·5.12 비회원 정리). 견적 행·판정·측정값·가격은 그대로.
 * 대상: 견적의 request_text·customer_note, 품목·리비전 품목의 재질·후가공 요청 원문, 그 견적의 AI 호출 입력·원출력·결과
 */
export async function clearCustomerTexts(
  tx: Tx,
  quoteIds: string[],
): Promise<void> {
  if (!quoteIds.length) return;
  const quotes = sql`ANY(${sql.param(quoteIds)}::uuid[])`;
  await tx.execute(sql`
    UPDATE quotes SET request_text = NULL, customer_note = NULL
     WHERE id = ${quotes}
       AND (request_text IS NOT NULL OR customer_note IS NOT NULL)`);
  await tx.execute(sql`
    UPDATE quote_items SET requested_material_text = NULL, requested_finish_text = NULL
     WHERE quote_id = ${quotes}
       AND (requested_material_text IS NOT NULL OR requested_finish_text IS NOT NULL)`);
  await tx.execute(sql`
    UPDATE quote_revision_items SET requested_material_text = NULL, requested_finish_text = NULL
     WHERE quote_id = ${quotes}
       AND (requested_material_text IS NOT NULL OR requested_finish_text IS NOT NULL)`);
  await tx.execute(sql`
    UPDATE ai_call_logs SET input_text = NULL, raw_output = NULL, result = NULL
     WHERE quote_id = ${quotes}
       AND (input_text IS NOT NULL OR raw_output IS NOT NULL OR result IS NOT NULL)`);
}
