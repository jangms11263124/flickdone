import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { analysisJobs, outboxEvents, uploadedFiles } from '../db/schema';

/**
 * 분석 요청에 담는 분석기 버전·설정 (docs/api.md 12.1). 같은 값이면 워커가 기존 결과를 재사용한다 (ERD 3.7).
 * AI112 통합 분석기·WORKER_ANALYZER_VERSION과 함께 배포한다.
 */
export const ANALYZER_VERSION = '0.2.6';
export const ANALYSIS_SETTINGS = {
  repair: true,
  wallPercentile: 1,
  overhangAngleDeg: 45,
} as const;
/**
 * 분석 작업의 최대 시도 수. 형상 분석 실패는 대부분 같은 파일이면 매번 같은 결과라(진단 미완료·필수 측정 누락·
 * 단독 실행 메모리 초과) 다시 돌려도 기다리는 시간만 늘어 1번으로 끝낸다. 점유가 끊긴 시도(워커 중단·시도 15분 초과)도
 * 다시 보내지 않는다. 동시 실행 메모리 상한을 넘은 작은 파일만 워커가 단독 실행으로 한 번 더 돌린다.
 * DB 기본값(3)은 그대로 두고 새 작업에만 적용한다
 */
export const ANALYSIS_MAX_ATTEMPTS = 1;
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
      maxAttempts: ANALYSIS_MAX_ATTEMPTS,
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
