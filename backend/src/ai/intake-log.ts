import { maskEmails } from '@orinu/log-redaction';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { aiCallLogs } from '../db/schema';

/** 알려진 연락처·URL·토큰과 라벨이 붙은 이름·주소를 저장 전에 가린다. */
export function maskIntakeLog(text: string): string {
  return maskEmails(text)
    .replace(/(?:\+82[- .]?)?0?1[016789][- .]?\d{3,4}[- .]?\d{4}/g, '[PHONE]')
    .replace(/https?:\/\/[^\s"<>]+/g, '[URL]')
    .replace(/Bearer\s+[^\s"<>]+/gi, 'Bearer [MASKED]')
    .replace(
      /(이름|성명|주소|name|address)(\s*[":=：]\s*)[^\n,"}]+/gi,
      '$1$2[PERSONAL]',
    );
}

/** 견적들의 진행 중(IN_PROGRESS) 해석 기록을 포기로 닫는다. 그 회차는 쓴 것으로 센다 */
export function abandonPendingInterprets(tx: Tx, quoteIds: string[]) {
  return tx
    .update(aiCallLogs)
    .set({ error: 'ABANDONED', schemaValid: false })
    .where(
      and(
        inArray(aiCallLogs.quoteId, quoteIds),
        eq(aiCallLogs.kind, 'INTERPRET'),
        eq(aiCallLogs.error, 'IN_PROGRESS'),
      ),
    );
}
