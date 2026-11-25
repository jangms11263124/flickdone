import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './common';
import { modelJobKind, modelJobStatus } from './enums';
import { uploadedFiles } from './files';
import { users } from './users';

/**
 * ERD 10장 자연어 3D 작업 (생성·형태 편집·정밀 편집). 형상 분석(analysis_jobs)과 따로 둔다.
 * DB가 상태의 기준이다. GPU 워커는 NestJS 내부 API로 점유하고, CPU 단계는 outbox → Pub/Sub로 깨운다
 * (docs/ai/213-nl3d-contract.md 4·6장).
 */
export const modelJobs = pgTable(
  'model_jobs',
  {
    id: id(),
    publicId: varchar({ length: 24 }).notNull().unique(), // mjb_8Kd2xQ
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    kind: modelJobKind().notNull(),
    sourceFileId: uuid().references(() => uploadedFiles.id), // 편집의 원본 MODEL 파일. 생성이면 null
    // 편집의 원본으로 쓴 내 다 만든 작업(178, 계약 8.2). 그 작업의 result.stl(mm)을 원본으로 쓴다. 원본 파일과 둘 중 하나
    sourceJobId: uuid().references((): AnyPgColumn => modelJobs.id),
    interpretationId: varchar({ length: 64 }), // AI 해석 추적용
    plan: jsonb().$type<Record<string, unknown>>().notNull(), // 고객이 확정한 계획 (계약 3장)
    output: jsonb().$type<Record<string, unknown>>().notNull(), // maxDimensionMm·minWallMm
    status: modelJobStatus().notNull(),
    stage: varchar({ length: 32 }), // 화면 진행 단계 (계약 4.2)
    attemptId: uuid(), // 현재 단계를 점유한 실행
    attempts: integer().notNull().default(0), // 현재 단계의 실행 횟수
    leaseUntil: ts(),
    gpuOutput: jsonb().$type<Record<string, unknown>>(), // GPU 단계 결과 키·seed·mmPerUnit
    result: jsonb().$type<Record<string, unknown>>(), // CPU 단계 결과 (계약 7.1)
    failure: jsonb().$type<Record<string, unknown>>(), // 실패 (계약 7.2)
    resultFileId: uuid().references(() => uploadedFiles.id), // 고객이 확정해 등록한 MODEL 파일 (175)
    // 시연 모드로 접수한 작업. GPU·CPU 워커 대신 서버가 정한 시간 뒤 관리자가 올린 모델로 끝낸다 (master_mode_settings)
    demo: boolean().notNull().default(false),
    jobDeadlineAt: ts().notNull(), // 접수 + 30분. 넘으면 TIMEOUT
    createdAt: createdAt(),
    startedAt: ts(), // 워커가 처음 점유한 시각. 다시 점유해도 바꾸지 않는다 (화면 경과 시간)
    updatedAt: ts().notNull().defaultNow(),
    finishedAt: ts(),
  },
  (t) => [
    // 생성은 원본이 없고, 편집은 올린 파일 또는 다 만든 작업 중 정확히 하나가 원본이다
    check(
      'model_jobs_source_kind',
      sql`(${t.kind} = 'GENERATE') = (${t.sourceFileId} IS NULL AND ${t.sourceJobId} IS NULL)`,
    ),
    check(
      'model_jobs_one_source',
      sql`${t.sourceFileId} IS NULL OR ${t.sourceJobId} IS NULL`,
    ),
    // 고객당 진행 중 작업 1개 (GPU 1장을 나눠 쓴다)
    uniqueIndex('model_jobs_active_customer_uq')
      .on(t.customerId)
      .where(sql`${t.status} NOT IN ('SUCCEEDED', 'FAILED', 'CANCELED')`),
    index('model_jobs_customer_created_idx').on(t.customerId, t.createdAt),
    // GPU 워커가 오래된 대기 작업부터 집는다
    index('model_jobs_waiting_gpu_idx')
      .on(t.createdAt)
      .where(sql`${t.status} = 'WAITING_GPU'`),
  ],
);

/**
 * 말로 만들기 시연 모드 설정 (한 줄). 켜면 지정한 고객의 새로 만들기 요청은 Qwen·GPU·CPU를 거치지 않고
 * delaySeconds 뒤 관리자가 올린 모델로 끝난다. 모델은 올릴 때 형상 분석(DFM)을 미리 돌려 두고(sourceFileId),
 * 고객이 결과를 확정하면 그 분석 결과를 그대로 쓴다
 */
export const masterModeSettings = pgTable(
  'master_mode_settings',
  {
    id: smallint().primaryKey().default(1),
    enabled: boolean().notNull().default(false),
    delaySeconds: integer().notNull().default(60),
    subjectKo: varchar({ length: 40 }), // 확인 카드·요약·모델 칩·파일 이름에 보일 이름
    customerIds: uuid().array().notNull().default([]), // 시연 결과를 받을 고객 계정
    // 관리자 소유 분석용 MODEL 파일 (mm STL). 형상 분석 결과를 고객 복사본이 재사용한다
    sourceFileId: uuid().references(() => uploadedFiles.id),
    previewKey: varchar({ length: 64 }), // master-mode/<32hex>.glb, 화면 미리보기(Y가 위)
    modelName: varchar({ length: 255 }), // 올린 파일 이름 (관리자 화면 표시용)
    mesh: jsonb().$type<Record<string, unknown>>(), // 서버가 STL에서 잰 크기·부피·삼각형 수·덩어리 수
    // 견적 DFM 검증. 끄면 모든 고객의 새 견적 계산에서 제작 검사 6개를 PASS로 보인다(마스터 모드와 따로 켜고 끈다)
    dfmCheckEnabled: boolean().notNull().default(true),
    updatedBy: uuid().references(() => users.id),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [check('master_mode_settings_single_row', sql`${t.id} = 1`)],
);
