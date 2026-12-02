import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts, vector } from './common';
import {
  analysisFailureReason,
  analysisJobStatus,
  analysisTrigger,
  fileFormat,
  fileKind,
  fileRejectReason,
  fileStatus,
  lengthUnit,
  measuredTarget,
  outboxStatus,
  repairStatus,
} from './enums';
import { guestSessions, users } from './users';

/** ERD 3장 업로드 파일. 회원 또는 비회원 세션 중 정확히 하나가 소유 */
export const uploadedFiles = pgTable(
  'uploaded_files',
  {
    id: id(),
    publicId: varchar({ length: 24 }).notNull().unique(), // fil_8Kd2xQ
    ownerId: uuid().references(() => users.id),
    guestSessionId: uuid().references(() => guestSessions.id),
    kind: fileKind().notNull(),
    format: fileFormat().notNull(),
    originalName: varchar({ length: 255 }), // 정리 때 비움
    uploadKey: varchar({ length: 255 }).notNull(), // 서명 PUT용 임시 키 uploads/{임의 값}
    storageKey: varchar({ length: 255 }), // complete 때 새로 만든 불변 키 files/{임의 값}
    sizeBytes: bigint({ mode: 'number' }), // 복사된 불변 객체 기준
    sha256: char({ length: 64 }), // 워커가 불변 키에서 계산
    unit: lengthUnit().notNull(),
    status: fileStatus().notNull().default('UPLOADING'),
    rejectReason: fileRejectReason(),
    currentAnalysisJobId: uuid().references((): AnyPgColumn => analysisJobs.id), // 가장 최근 분석 작업 (상태 표시용)
    createdAt: createdAt(),
    deletedAt: ts(), // 원본 삭제 결정 (업무 트랜잭션)
    purgedAt: ts(), // 원본 객체 삭제 완료 (커밋 후 비동기)
  },
  (t) => [
    check(
      'uploaded_files_owner_xor',
      sql`(${t.ownerId} IS NOT NULL) <> (${t.guestSessionId} IS NOT NULL)`,
    ),
    // 원본 삭제 작업이 지울 행을 찾는다. 지운 행이 쌓여도 안 커짐
    index('uploaded_files_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL AND ${t.purgedAt} IS NULL`),
  ],
);

/** ERD 3장 분석 작업. DB가 작업 상태의 기준, Pub/Sub 메시지는 깨우는 신호 */
export const analysisJobs = pgTable(
  'analysis_jobs',
  {
    id: id(), // 메시지의 jobId
    fileId: uuid()
      .notNull()
      .references(() => uploadedFiles.id),
    trigger: analysisTrigger().notNull(),
    analysisKey: varchar({ length: 128 }), // 재사용 키 (워커가 해시 계산 후 채움)
    analyzerVersion: varchar({ length: 32 }).notNull(),
    status: analysisJobStatus().notNull().default('QUEUED'),
    failureReason: analysisFailureReason(),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(3),
    attemptId: uuid(), // 현재 점유한 실행의 시도 식별자
    leaseUntil: ts(), // 점유 만료 시각
    attemptStartedAt: ts(),
    attemptDeadlineAt: ts(), // 시작 + 15분, 작업 전체 기한 이하
    nextAttemptAt: ts(), // 재시도 가능 시각
    queueDeadlineAt: ts().notNull(), // 첫 점유 대기 기한 (queued_at + 30분)
    jobDeadlineAt: ts().notNull(), // 작업 전체 기한 (queued_at + 90분)
    lastPublishedAt: ts(),
    postProcessStartedAt: ts(), // 완료 후처리(임베딩·화면 알림)를 맡은 시각
    postProcessCompletedAt: ts(),
    postProcessAttempts: integer().notNull().default(0), // 최대 3
    lastError: text(),
    meshAnalysisId: uuid().references((): AnyPgColumn => meshAnalyses.id), // 성공 시
    reused: boolean().notNull().default(false),
    queuedAt: createdAt(),
    finishedAt: ts(),
  },
  (t) => [
    // 파일당 진행 중 작업 1개 (ERD 9장)
    uniqueIndex('analysis_jobs_active_file_uq')
      .on(t.fileId)
      .where(sql`${t.status} IN ('QUEUED', 'RUNNING')`),
  ],
);

/** ERD 3장 형상 분석 결과. analysis_key가 같으면 재사용 */
export const meshAnalyses = pgTable('mesh_analyses', {
  id: id(),
  analysisKey: varchar({ length: 128 }).notNull().unique(), // sha256 + unit + analyzer_version + settings_hash
  analyzerVersion: varchar({ length: 32 }).notNull(),
  settingsHash: varchar({ length: 64 }).notNull(),
  unit: lengthUnit().notNull(), // 입력 단위
  measuredTarget: measuredTarget().notNull(),
  repairStatus: repairStatus().notNull(),
  outputStorageKey: varchar({ length: 255 }), // mm 기준 출력용 파일. 원본이 mm이고 수리 불필요면 null
  previewStorageKey: varchar({ length: 255 }), // 원본 10MiB 초과 시 간략화한 미리보기 메시 (D1)
  // scale을 고정하지 않아 worker JSON과 같은 측정값을 반올림 없이 보존한다.
  bboxXMm: numeric(), // 원본 방향 기준
  bboxYMm: numeric(),
  bboxZMm: numeric(),
  orientations: jsonb().$type<
    {
      code: string;
      bboxMm: { x: number; y: number; z: number };
      overhangRatio: number;
    }[]
  >(), // 축 정렬 6방향별 bbox·overhang_ratio
  volumeMm3: numeric({ precision: 14, scale: 3 }), // 수리 실패면 null
  surfaceAreaMm2: numeric({ precision: 14, scale: 3 }),
  overhangRatio: numeric(), // 원본 방향 기준. 선택 방향의 비율은 orientations에서 읽는다.
  isWatertight: boolean(),
  isManifold: boolean(),
  hasSelfIntersection: boolean(),
  triangleCount: integer(),
  wallThicknessP01Mm: numeric('wall_thickness_p01_mm'), // 벽 두께 분포 하위 1%
  wallLocalMinMm: numeric(), // 측정 상태 v2: 마주 보는 면 기준 국소 최솟값. PROBED일 때만 값
  minFeatureMm: numeric(),
  hasEnclosedCavity: boolean(),
  measurementStatus: jsonb().$type<Record<string, unknown>>(), // DFM-02: 측정 상태·근거 보관. null을 부재 확인으로 해석하지 않는다.
  features: jsonb().$type<Record<string, number>>(), // RAG용 특징값 원본
  pinSplit: jsonb().$type<Record<string, unknown>>(), // 핀 분리 요약(state·p01State·minimumPinWidthMm). null = 저장 전 분석 (S15P31D110-331)
  meshErrors: jsonb().$type<Record<string, unknown>>(), // 메시 오류 개수(열린 구멍·잘못 이어진 면·교차 면, docs/ai/422). null = 저장 전 분석 (S15P31D110-435)
  embedding: vector(), // 활성 버전으로 생성
  embeddingVersion: varchar({ length: 32 }),
  createdAt: createdAt(),
});

/** ERD 3장 outbox: 분석 요청을 커밋 후 Pub/Sub에 발행 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    eventType: varchar({ length: 40 }).notNull(), // ANALYSIS_REQUESTED | MODEL_JOB_CPU_REQUESTED
    aggregateId: uuid().notNull(), // eventType에 따라 analysis_jobs.id | model_jobs.id
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    status: outboxStatus().notNull().default('PENDING'),
    publishAttempts: integer().notNull().default(0),
    availableAt: ts().notNull().defaultNow(), // 발행 가능 시각 (재시도 대기)
    lastError: text(),
    createdAt: createdAt(),
    publishedAt: ts(),
  },
  // 발행기가 1초마다 보낼 행을 찾는다. 보낸 행이 쌓여도 안 커짐
  (t) => [
    index('outbox_events_pending_idx')
      .on(t.availableAt)
      .where(sql`${t.status} = 'PENDING'`),
  ],
);

/** ERD 3장 출력 이력(더미). 정의서 9.3: embedding vector 컬럼 */
export const printHistory = pgTable('print_history', {
  id: id(),
  historyNo: varchar({ length: 20 }).notNull().unique(), // PH-0001
  printedDate: date({ mode: 'date' }).notNull(),
  shapeRef: varchar({ length: 20 }), // SHP-019
  materialCode: varchar({ length: 32 }).notNull(),
  layerHeightMm: numeric({ precision: 4, scale: 2 }).notNull(),
  quantity: integer().notNull(),
  predictedPrintSeconds: integer().notNull(),
  actualPrintSeconds: integer().notNull(),
  predictedMaterialMm3: numeric({ precision: 14, scale: 3 }).notNull(), // 더미 ml × 1000
  actualMaterialMm3: numeric({ precision: 14, scale: 3 }).notNull(),
  defect: boolean().notNull().default(false),
  defectType: varchar({ length: 40 }),
  reprinted: boolean().notNull().default(false),
  features: jsonb().$type<Record<string, number>>(),
  embedding: vector(),
  embeddingVersion: varchar({ length: 32 }),
});
