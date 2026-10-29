import type { MessageEvent } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { filter, interval, map, merge, takeUntil, type Observable } from 'rxjs';
import type { Tx } from '../common/idempotency.service';
import type { PgListener } from '../db/pg-listener';

export const HEARTBEAT_MS = 30_000;
// 매번 새 객체: Nest가 보낸 메시지에 id를 써 넣으므로 공유하면 모든 연결의 번호가 하나로 고정된다
const updated = (): MessageEvent => ({ data: { type: 'QUOTE_UPDATED' } });

/** 견적 화면 신호 (docs/erd.md 7.5). 커밋될 때 모든 인스턴스에 전달되고, 한 트랜잭션의 같은 신호는 하나로 합쳐진다 */
export async function notifyQuote(tx: Tx, quoteNo: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify('quote_events', ${quoteNo})`);
}

/** 그 파일을 쓰는 견적마다 신호 (버린 견적·뺀 품목 제외) */
export async function notifyQuotesUsingFile(
  tx: Tx,
  fileId: string,
): Promise<void> {
  await tx.execute(sql`
    SELECT pg_notify('quote_events', q.quote_no) FROM quotes q
     WHERE q.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM quote_items i
                    WHERE i.quote_id = q.id AND i.file_id = ${fileId} AND i.removed_at IS NULL)`);
}

/**
 * `GET /quotes/{quoteNo}/events` 스트림. 그 견적 신호와 신호 연결 재연결(놓친 신호 보완)을 QUOTE_UPDATED로 보내고,
 * 30초마다 주석 줄로 연결을 유지한다 (nginx /api/ 읽기 제한 130초). 앱이 꺼지면 끝난다
 */
export function quoteEventStream(
  listener: {
    channel: PgListener['channel'];
    reconnected: Observable<void>;
    closing: Observable<void>;
  },
  quoteNo: string,
): Observable<MessageEvent> {
  return merge(
    listener.channel('quote_events').pipe(
      filter((no) => no === quoteNo),
      map(updated),
    ),
    listener.reconnected.pipe(map(updated)),
    interval(HEARTBEAT_MS).pipe(map((): MessageEvent => ({ comment: 'ping' }))),
  ).pipe(takeUntil(listener.closing));
}
