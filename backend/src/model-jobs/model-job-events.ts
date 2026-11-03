import type { MessageEvent } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { filter, interval, map, merge, takeUntil, type Observable } from 'rxjs';
import type { Tx } from '../common/idempotency.service';
import type { Db } from '../db/drizzle.module';
import type { PgListener } from '../db/pg-listener';

export const PING_MS = 30_000;
// 매번 새 객체: Nest가 보낸 메시지에 id를 써 넣으므로 공유하면 모든 연결의 번호가 하나로 고정된다
const updated = (): MessageEvent => ({ data: { type: 'MODEL_JOB_UPDATED' } });
const ping = (): MessageEvent => ({ data: { type: 'PING' } });

/** 작업 변경 신호 (계약 8.1). 커밋될 때 모든 인스턴스에 전달되고, 한 트랜잭션의 같은 신호는 하나로 합쳐진다 */
export async function notifyModelJob(db: Db | Tx, publicId: string) {
  await db.execute(sql`SELECT pg_notify('model_job_events', ${publicId})`);
}

/**
 * `GET /model-jobs/{jobId}/events` 스트림. 그 작업 신호와 신호 연결 재연결(놓친 신호 보완)을 MODEL_JOB_UPDATED로 보낸다.
 * 견적 SSE와 달리 30초 ping을 주석 줄이 아닌 이벤트로 보낸다: 브라우저 EventSource는 주석 줄을 알려 주지 않아
 * 화면이 조용히 끊긴 연결을 알아챌 수 없다 (계약 8.1, nginx /api/ 읽기 제한 130초). 앱이 꺼지면 끝난다
 */
export function modelJobEventStream(
  listener: {
    channel: PgListener['channel'];
    reconnected: Observable<void>;
    closing: Observable<void>;
  },
  publicId: string,
): Observable<MessageEvent> {
  return merge(
    listener.channel('model_job_events').pipe(
      filter((id) => id === publicId),
      map(updated),
    ),
    listener.reconnected.pipe(map(updated)),
    interval(PING_MS).pipe(map(ping)),
  ).pipe(takeUntil(listener.closing));
}
