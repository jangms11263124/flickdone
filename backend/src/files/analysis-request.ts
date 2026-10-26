import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { analysisJobs, outboxEvents, uploadedFiles } from '../db/schema';

/**
 * 분석 요청에 담는 분석기 버전·설정 (docs/api.md 12.1). 같은 값이면 워커가 기존 결과를 재사용한다 (ERD 3.7).
 * shortcut: 값은 api.md 예시값이다. AI 담당(워커)과 실제 값을 맞추면 바꾼다
 */
export const ANALYZER_VERSION = '0.1.0';
export const ANALYSIS_SETTINGS = {
  repair: true,
  wallPercentile: 1,
  overhangAngleDeg: 45,
} as const;
export const SETTINGS_HASH = createHash('sha256')
  .update(JSON.stringify(ANALYSIS_SETTINGS))
  .digest('hex');

type Trigger = (typeof analysisJobs.$inferInsert)['trigger'];
type AnalysisJob = typeof analysisJobs.$inferSelect;

/**
 * 분석 작업과 발행 대기 행을 같은 트랜잭션에 만들고 파일의 현재 작업으로 건다 (ERD 3.4·3.5).
 * 기한: 첫 점유 대기 30분, 작업 전체 90분 (docs/api.md 3장 기한). 발행은 발행기(-155)가 한다
 */
export async function enqueueAnalysis(
  tx: Tx,
  file: { id: string; storageKey: string; unit: 'MM' | 'INCH' },
  trigger: Trigger,
): Promise<AnalysisJob> {
  const [job] = await tx
    .insert(analysisJobs)
    .values({
      id: uuidv7(),
      fileId: file.id,
      trigger,
      analyzerVersion: ANALYZER_VERSION,
      queueDeadlineAt: sql`now() + interval '30 minutes'`,
      jobDeadlineAt: sql`now() + interval '90 minutes'`,
    })
    .returning();
  if (!job) throw new Error('분석 작업 생성 실패');
  await tx.insert(outboxEvents).values({
    id: uuidv7(),
    eventType: 'ANALYSIS_REQUESTED',
    aggregateId: job.id,
    payload: {
      jobId: job.id,
      fileId: file.id,
      storageKey: file.storageKey,
      unit: file.unit,
      analyzerVersion: ANALYZER_VERSION,
      settings: ANALYSIS_SETTINGS,
      settingsHash: SETTINGS_HASH,
    },
  });
  await tx
    .update(uploadedFiles)
    .set({ currentAnalysisJobId: job.id })
    .where(eq(uploadedFiles.id, file.id));
  return job;
}
