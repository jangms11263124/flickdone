import { and, eq } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import type { Db } from '../db/drizzle.module';
import { modelJobs } from '../db/schema';

/**
 * 고객 본인의 작업. 남의 작업과 없는 작업은 똑같이 undefined다(호출한 쪽이 같은 404로 답한다).
 * lock이면 행을 FOR UPDATE로 잠근다
 */
export async function ownedModelJob(
  db: Db | Tx,
  customerId: string,
  jobId: string,
  lock = false,
) {
  const query = db
    .select()
    .from(modelJobs)
    .where(
      and(eq(modelJobs.publicId, jobId), eq(modelJobs.customerId, customerId)),
    );
  const [job] = lock ? await query.for('update') : await query;
  return job;
}
