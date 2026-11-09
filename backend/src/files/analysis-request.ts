import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { analysisJobs, outboxEvents, uploadedFiles } from '../db/schema';

/**
 * 분석 요청에 담는 분석기 버전·설정 (docs/api.md 12.1). 같은 값이면 워커가 기존 결과를 재사용한다 (ERD 3.7).
 * AI112 통합 분석기·WORKER_ANALYZER_VERSION과 함께 배포한다.
 */
export const ANALYZER_VERSION = '0.2.4';
export const ANALYSIS_SETTINGS = {
  repair: true,
  wallPercentile: 1,
  overhangAngleDeg: 45,
} as const;
export const SETTINGS_HASH = createHash('sha256')
  .update(JSON.stringify(ANALYSIS_SETTINGS))
  .digest('hex');

type AnalysisJob = typeof analysisJobs.$inferSelect;
type Trigger = AnalysisJob['trigger'];

/** 분석할 파일: 불변 키와 입력 단위 */
export type AnalysisTarget = {
  id: string;
  storageKey: string;
  unit: 'MM' | 'INCH';
};

/** Pub/Sub 분석 요청 메시지 (docs/api.md 12.1) */
export type AnalysisRequested = {
  jobId: string;
  fileId: string;
  storageKey: string;
  unit: 'MM' | 'INCH';
  analyzerVersion: string;
  settings: typeof ANALYSIS_SETTINGS;
  settingsHash: string;
};

/**
 * 작업의 분석 요청 메시지. 처음 등록과 감시기 재발행(ERD 3.11)이 같은 함수로 만든다. 버전은 작업에 기록된 값.
 * shortcut: 설정은 작업마다 저장하지 않는다 → 설정을 바꿀 때는 ANALYZER_VERSION도 함께 올린다
 */
export function analysisRequested(
  job: Pick<AnalysisJob, 'id' | 'analyzerVersion'>,
  file: AnalysisTarget,
): AnalysisRequested {
  return {
    jobId: job.id,
    fileId: file.id,
    storageKey: file.storageKey,
    unit: file.unit,
    analyzerVersion: job.analyzerVersion,
    settings: ANALYSIS_SETTINGS,
    settingsHash: SETTINGS_HASH,
  };
}

/**
 * 분석 작업과 발행 대기 행을 같은 트랜잭션에 만들고 파일의 현재 작업으로 건다 (ERD 3.4·3.5).
 * 기한: 첫 점유 대기 30분, 작업 전체 90분 (docs/api.md 3장 기한). 발행은 발행기(-155)가 한다
 */
export async function enqueueAnalysis(
  tx: Tx,
  file: AnalysisTarget,
  trigger: Trigger,
): Promise<AnalysisJob> {
  // 3D 작업 결과 수락(model-job-results)은 트랜잭션 안에서 저장소 복사를 해 수십 초 걸릴 수 있어 now()(트랜잭션 시작 시각)는 낡는다 (ERD 3.10)
  const queuedAt = sql`statement_timestamp()`;
  const [job] = await tx
    .insert(analysisJobs)
    .values({
      id: uuidv7(),
      fileId: file.id,
      trigger,
      analyzerVersion: ANALYZER_VERSION,
      queuedAt,
      queueDeadlineAt: sql`${queuedAt} + interval '30 minutes'`,
      jobDeadlineAt: sql`${queuedAt} + interval '90 minutes'`,
    })
    .returning();
  if (!job) throw new Error('분석 작업 생성 실패');
  await tx.insert(outboxEvents).values({
    id: uuidv7(),
    eventType: 'ANALYSIS_REQUESTED',
    aggregateId: job.id,
    payload: analysisRequested(job, file),
  });
  await tx
    .update(uploadedFiles)
    .set({ currentAnalysisJobId: job.id })
    .where(eq(uploadedFiles.id, file.id));
  return job;
}
