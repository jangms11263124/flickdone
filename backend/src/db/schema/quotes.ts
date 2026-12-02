import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './common';
import {
  aiCallKind,
  calcStatus,
  dfmRuleCode,
  dfmVerdict,
  explanationSource,
  orientation,
  pricingSource,
  quoteStatus,
  reviewTaskStatus,
  revisionCreatedByType,
} from './enums';
import { meshAnalyses, printHistory, uploadedFiles } from './files';
import { pricingPolicies } from './master';
import { orders } from './orders';
import { guestSessions, users } from './users';

/** ERD 4장 견적서. 1장 = 품목 여러 개 (정의서 F1-06, 회사 피드백 C9). 상태는 정의서 8.1의 6개 */
export const quotes = pgTable(
  'quotes',
  {
    id: id(),
    quoteNo: varchar({ length: 20 }).notNull().unique(), // Q-261020-0007 (4자리 이상)
    customerId: uuid().references(() => users.id),
    guestSessionId: uuid().references(() => guestSessions.id),
    status: quoteStatus().notNull().default('DRAFT'),
    requestText: text(), // 사양서 (글)
    specFileId: uuid().references(() => uploadedFiles.id), // 사양서 파일 (견적 1건 전용)
    customerNote: text(),
    requestedDueDate: date({ mode: 'date' }),
    needsReview: boolean().notNull().default(false), // AI 해석 2회 후 미확정, 또는 실패 회차 2회
    sourceOrderId: uuid().references((): AnyPgColumn => orders.id), // 재주문 원본 주문
    currentRevisionNo: integer(), // DRAFT는 null
    expiresAt: ts(), // QUOTED가 될 때마다 + 14일
    createdAt: createdAt(),
    updatedAt: ts().notNull().defaultNow(),
    deletedAt: ts(), // DRAFT 버리기 (soft delete, 정의서 9.3)
  },
  (t) => [
    check(
      'quotes_owner_xor',
      sql`(${t.customerId} IS NOT NULL) <> (${t.guestSessionId} IS NOT NULL)`,
    ),
    uniqueIndex('quotes_spec_file_uq')
      .on(t.specFileId)
      .where(sql`${t.specFileId} IS NOT NULL`), // 사양서 파일은 견적 1건 전용
  ],
);

/** ERD 4장 작업 중 품목 (= 장바구니 줄). item_no는 1부터 발급 순서대로, 99까지, 재사용 없음 */
export const quoteItems = pgTable(
  'quote_items',
  {
    id: id(),
    quoteId: uuid()
      .notNull()
      .references(() => quotes.id),
    itemNo: integer().notNull(),
    fileId: uuid()
      .notNull()
      .references(() => uploadedFiles.id), // 3D 파일 (MODEL)
    materialCode: varchar({ length: 32 }), // 미확정이면 null
    quantity: integer(), // 1 ~ 10,000. 미확정이면 null
    finishCodes: varchar({ length: 32 }).array().notNull().default([]), // 고객이 고른 것
    layerHeightMm: numeric({ precision: 4, scale: 2 }), // 생략 시 장비 기본값
    requestedMaterialText: text(), // 마스터에 없는 재질 요청 원문
    requestedFinishText: text(),
    draftOptions: jsonb().$type<Record<string, unknown>>(), // 재주문·AI 제안으로 미리 채운 값 (참고용)
    addedAt: createdAt(),
    removedAt: ts(), // DRAFT에서 뺌 (soft)
  },
  (t) => [
    unique('quote_items_quote_item_no_uq').on(t.quoteId, t.itemNo),
    unique('quote_items_quote_id_id_uq').on(t.quoteId, t.id), // 리비전 품목 복합 FK용
    check('quote_items_item_no_range', sql`${t.itemNo} BETWEEN 1 AND 99`),
    check(
      'quote_items_quantity_range',
      sql`${t.quantity} IS NULL OR ${t.quantity} BETWEEN 1 AND 10000`,
    ),
  ],
);

/** ERD 4장 AI 호출 로그 (사양서 해석·DFM 설명·임베딩). 입력·원출력은 마스킹 후 저장 */
export const aiCallLogs = pgTable('ai_call_logs', {
  id: id(),
  kind: aiCallKind().notNull(),
  quoteId: uuid().references(() => quotes.id), // 견적 관련 호출 (EMBED는 null)
  meshAnalysisId: uuid().references(() => meshAnalyses.id), // EMBED 대상
  printHistoryId: uuid().references(() => printHistory.id), // EMBED 대상 (이력 백필)
  embeddingVersion: varchar({ length: 32 }), // EMBED일 때 요청한 버전 (실패 행에도 기록)
  round: integer(), // INTERPRET 되물음 회차
  attemptNo: integer(), // 같은 회차 안의 호출 순번
  inputFileId: uuid().references(() => uploadedFiles.id), // 모델에 실제로 넘긴 사양서 파일
  inputText: text(),
  rawOutput: text(),
  result: jsonb().$type<Record<string, unknown>>(),
  schemaValid: boolean(),
  model: varchar({ length: 100 }),
  promptVersion: varchar({ length: 32 }),
  latencyMs: integer(),
  error: varchar({ length: 255 }),
  createdAt: createdAt(),
});

/** ERD 4장 리비전 = 견적서 전체 스냅샷. 저장 후 수정하지 않음 */
export const quoteRevisions = pgTable(
  'quote_revisions',
  {
    id: id(),
    quoteId: uuid()
      .notNull()
      .references(() => quotes.id),
    revisionNo: integer().notNull(),
    pricingPolicyId: uuid()
      .notNull()
      .references(() => pricingPolicies.id),
    machineProfileCode: varchar({ length: 32 }).notNull(), // 계산에 쓴 장비
    embeddingVersion: varchar({ length: 32 }), // RAG에 쓴 임베딩 버전 (재현용)
    createdByType: revisionCreatedByType().notNull(),
    createdBy: uuid().references(() => users.id),
    changeReason: text(), // 운영자 단가 조정 사유
    requestedDueDate: date({ mode: 'date' }), // 평가 당시 희망 납기
    itemsTotalKrw: bigint({ mode: 'number' }), // 품목 합계의 합 (공급가)
    totalKrw: bigint({ mode: 'number' }), // 100원 단위로 1번 반올림. 주문이 그대로 복사
    vatRate: numeric({ precision: 5, scale: 4 }).notNull(),
    vatKrw: bigint({ mode: 'number' }), // 원(total × vat_rate)
    currency: varchar({ length: 3 }).notNull().default('KRW'),
    leadTimeBusinessDays: integer(), // 품목 중 최대
    dfmVerdict: dfmVerdict(), // 품목 중 최악
    createdAt: createdAt(),
  },
  (t) => [
    unique('quote_revisions_quote_rev_no_uq').on(t.quoteId, t.revisionNo),
    unique('quote_revisions_quote_id_id_uq').on(t.quoteId, t.id), // review_tasks·orders 복합 FK용
  ],
);

/** ERD 4장 리비전 안 품목 스냅샷. 가격·DFM·출력 파일 결정은 여기 */
export const quoteRevisionItems = pgTable(
  'quote_revision_items',
  {
    id: id(),
    quoteRevisionId: uuid()
      .notNull()
      .references(() => quoteRevisions.id),
    quoteId: uuid().notNull(), // quote_items 복합 FK용 (리비전의 견적과 같아야 함)
    quoteItemId: uuid().notNull(),
    itemNo: integer().notNull(),
    fileId: uuid()
      .notNull()
      .references(() => uploadedFiles.id),
    calcStatus: calcStatus().notNull(),
    pricingSource: pricingSource(),
    meshAnalysisId: uuid().references(() => meshAnalyses.id), // 계산에 쓴 결과
    outputMeshAnalysisId: uuid().references(() => meshAnalyses.id), // 출력 파일을 정하는 결과
    materialCode: varchar({ length: 32 }),
    requestedMaterialText: text(),
    requestedFinishText: text(),
    quantity: integer(),
    finishCodes: varchar({ length: 32 }).array().notNull().default([]), // 필수 후공정 포함
    layerHeightMm: numeric({ precision: 4, scale: 2 }),
    orientation: orientation(),
    materialCostKrw: integer(), // 보정 후 개당 재료비
    machineCostKrw: integer(),
    finishCostKrw: integer(), // 개당 후공정비 (PER_SURFACE 합)
    lineFixedCostKrw: integer(), // 품목당 1회 후공정비 (PER_ITEM 합, B5)
    ragTimeFactor: numeric({ precision: 6, scale: 4 }), // 장비비에만 적용 (B2)
    ragMaterialFactor: numeric({ precision: 6, scale: 4 }), // 재료비에만 적용
    costKrw: integer(), // 보정 후 개당 원가
    marginRate: numeric({ precision: 5, scale: 4 }),
    marginKrw: integer(),
    unitPriceKrw: integer(), // 할인 전 개당 단가 (MANUAL이면 최종 단가)
    quantityDiscountRate: numeric({ precision: 5, scale: 4 }),
    lineTotalKrw: bigint({ mode: 'number' }), // 원(단가 × 수량 × 할인율) + 품목당 후공정비
    leadTimeBusinessDays: integer(),
    dfmVerdict: dfmVerdict(),
    breakdown: jsonb().$type<Record<string, unknown>>(), // 계산 중간값 전체
  },
  (t) => [
    unique('quote_revision_items_rev_item_no_uq').on(
      t.quoteRevisionId,
      t.itemNo,
    ),
    foreignKey({
      name: 'quote_revision_items_quote_item_fk',
      columns: [t.quoteId, t.quoteItemId],
      foreignColumns: [quoteItems.quoteId, quoteItems.id],
    }),
    check(
      'quote_revision_items_quantity_range',
      sql`${t.quantity} IS NULL OR ${t.quantity} BETWEEN 1 AND 10000`,
    ),
  ],
);

/** ERD 4장 DFM 판정 (정의서 9.3 dfm_results). AI 설명은 커밋 후 비동기로 채움 */
export const dfmResults = pgTable('dfm_results', {
  id: id(),
  quoteRevisionItemId: uuid()
    .notNull()
    .references(() => quoteRevisionItems.id),
  ruleCode: dfmRuleCode().notNull(),
  verdict: dfmVerdict().notNull(),
  ackRequired: boolean().notNull().default(true), // WARN일 때 주문 동의 대상. 핀 없는 미세 피처 안내(DFM-11) · 벽 두께 제외 관측 안내는 false
  measuredValue: numeric(),
  threshold: numeric(),
  explanation: text(), // 고객용 설명
  explanationSource: explanationSource().notNull().default('DEFAULT'),
  explanationModel: varchar({ length: 100 }),
  explanationPromptVersion: varchar({ length: 32 }),
});

/** ERD 4장 RAG 보정 근거 (운영자 화면 표시, 불량·유사도 0 이하 이력은 제외 표시 — B3) */
export const ragMatches = pgTable('rag_matches', {
  id: id(),
  quoteRevisionItemId: uuid()
    .notNull()
    .references(() => quoteRevisionItems.id),
  printHistoryId: uuid()
    .notNull()
    .references(() => printHistory.id),
  rank: integer().notNull(),
  similarity: numeric({ precision: 6, scale: 4 }).notNull(),
  timeRatio: numeric({ precision: 8, scale: 4 }).notNull(), // 실제/예측 출력시간
  materialRatio: numeric({ precision: 8, scale: 4 }).notNull(), // 실제/예측 재료량
  excluded: boolean().notNull().default(false),
});

/** ERD 4장 검토 건. 한 견적에 열린 검토는 1건 */
export const reviewTasks = pgTable(
  'review_tasks',
  {
    id: id(),
    publicId: varchar({ length: 24 }).notNull().unique(),
    quoteId: uuid()
      .notNull()
      .references(() => quotes.id),
    quoteRevisionId: uuid().notNull(), // 검토 대상 리비전 (복합 FK)
    status: reviewTaskStatus().notNull().default('OPEN'),
    reasons: jsonb()
      .$type<{ code: string; detail?: string; itemNo?: number }[]>()
      .notNull(),
    assigneeId: uuid().references(() => users.id),
    resolutionNote: text(),
    rejectionReason: text(), // 반려 시 필수
    expectedReplyAt: ts(),
    resolvedBy: uuid().references(() => users.id),
    resolvedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('review_tasks_open_quote_uq')
      .on(t.quoteId)
      .where(sql`${t.status} = 'OPEN'`),
    foreignKey({
      name: 'review_tasks_quote_revision_fk',
      columns: [t.quoteId, t.quoteRevisionId],
      foreignColumns: [quoteRevisions.quoteId, quoteRevisions.id],
    }),
  ],
);
