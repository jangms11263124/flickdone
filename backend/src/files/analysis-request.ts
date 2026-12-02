import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { analysisJobs, outboxEvents, uploadedFiles } from '../db/schema';
import { customerMayDownload } from './download-lock';

/**
 * 분석 요청에 담는 분석기 버전·설정 (docs/api.md 12.1). 같은 값이면 워커가 기존 결과를 재사용한다 (ERD 3.7).
 * AI112 통합 분석기·WORKER_ANALYZER_VERSION과 함께 배포한다.
 */
export const ANALYZER_VERSION = '0.2.8';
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
const settingsHash = (settings: object) =>
  createHash('sha256').update(JSON.stringify(settings)).digest('hex');
export const SETTINGS_HASH = settingsHash(ANALYSIS_SETTINGS);
/**
 * 고객에게 원본을 주지 않는 파일(말로 만든 결과 · 작품 복사본 · 시연 원본, download-lock)의 분석 설정.
 * 크기와 상관없이 화면용 미리보기 메시(2만 면, 작품은 아래 10만 면)를 만들게 한다 → download-url PREVIEW가 원본 대신 준다 (S15P31D110-452).
 * 설정이 다르면 해시 · 분석 키가 달라 미리보기 없는 결과를 재사용하지 않는다. 고객이 올린 파일은 지금 설정 그대로다.
 * 워커(AI/mesh_measurement OPTIONAL_REQUEST_KEYS)를 먼저 배포해야 한다: 옛 워커는 모르는 키를 거절한다
 */
export const DISPLAY_PREVIEW_SETTINGS = {
  ...ANALYSIS_SETTINGS,
  displayPreview: true,
} as const;
export const DISPLAY_PREVIEW_SETTINGS_HASH = settingsHash(
  DISPLAY_PREVIEW_SETTINGS,
);
/**
 * 작품(촉각 부조) 파일의 화면용 미리보기는 10만 면(약 5MB). 2만 면이면 붓질 결이 뭉개져 촉각 감상용으로 부족하고,
 * 10만 면도 원본의 잔결 · 가장자리까지 같지 않아 받아 가도 원본 품질은 안 나온다 (2026-11-25 팀장 결정)
 */
export const EXHIBIT_DISPLAY_PREVIEW_SETTINGS = {
  ...DISPLAY_PREVIEW_SETTINGS,
  displayPreviewFaces: 100_000,
} as const;
export const EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH = settingsHash(
  EXHIBIT_DISPLAY_PREVIEW_SETTINGS,
);
/** 작품 견적 복사본(exhibits/…)과 작품 기부 견적용 복사본(exhibit-estimate:exhibits/…)의 upload_key */
const isExhibitSource = (uploadKey: string) =>
  uploadKey.startsWith('exhibits/') ||
  uploadKey.startsWith('exhibit-estimate:');

/** 파일 출처별 분석 설정: 고객 업로드는 그대로, 그 밖은 화면용 미리보기(작품은 10만 면) */
export function analysisSettingsFor(file: Pick<AnalysisTarget, 'uploadKey'>) {
  if (customerMayDownload(file))
    return { settings: ANALYSIS_SETTINGS, settingsHash: SETTINGS_HASH };
  if (isExhibitSource(file.uploadKey))
    return {
      settings: EXHIBIT_DISPLAY_PREVIEW_SETTINGS,
      settingsHash: EXHIBIT_DISPLAY_PREVIEW_SETTINGS_HASH,
    };
  return {
    settings: DISPLAY_PREVIEW_SETTINGS,
    settingsHash: DISPLAY_PREVIEW_SETTINGS_HASH,
  };
}

type AnalysisJob = typeof analysisJobs.$inferSelect;
type Trigger = AnalysisJob['trigger'];

/** 분석할 파일: 불변 키와 입력 단위, 출처(upload_key: 화면용 미리보기를 요구할지 정한다) */
export type AnalysisTarget = {
  id: string;
  storageKey: string;
  unit: 'MM' | 'INCH';
  uploadKey: string;
};

/** Pub/Sub 분석 요청 메시지 (docs/api.md 12.1) */
export type AnalysisRequested = {
  jobId: string;
  fileId: string;
  storageKey: string;
  unit: 'MM' | 'INCH';
  analyzerVersion: string;
  settings:
    | typeof ANALYSIS_SETTINGS
    | typeof DISPLAY_PREVIEW_SETTINGS
    | typeof EXHIBIT_DISPLAY_PREVIEW_SETTINGS;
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
    ...analysisSettingsFor(file),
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
