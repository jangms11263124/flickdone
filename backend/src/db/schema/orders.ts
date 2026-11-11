import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { bytea, createdAt, id, ts } from './common';
import {
  actorType,
  eventSource,
  idempotencyScope,
  idempotencyStatus,
  notAppliedReason,
  notificationChannel,
  notificationStatus,
  orderStatus,
  orientation,
  paymentKind,
  paymentProvider,
  paymentPurpose,
  paymentResult,
  paymentStatus,
  dfmRuleCode,
  pricingSource,
  remakeFault,
} from './enums';
import { meshAnalyses, uploadedFiles } from './files';
import { quoteRevisionItems, quoteRevisions, quotes } from './quotes';
import { serviceClients, users } from './users';

/** ERD 6장 주문 = 견적서 1장. 상태는 주문 단위(정의서 8.2). 금액은 리비전에서 복사 */
export const orders = pgTable(
  'orders',
  {
    id: id(),
    orderNo: varchar({ length: 24 }).notNull().unique(), // ORD-261020-0003 (4자리 이상)
    customerId: uuid()
      .notNull()
      .references(() => users.id),
    quoteId: uuid()
      .notNull()
      .references((): AnyPgColumn => quotes.id)
      .unique(), // 견적서 1장은 주문 1번만
    quoteRevisionId: uuid().notNull(), // 구매한 리비전 (복합 FK)
    status: orderStatus().notNull().default('RECEIVED'),
    statusOccurredAt: ts().notNull().defaultNow(), // 마지막 적용 이벤트 시각
    productionStartedAt: ts(), // 처음 QUEUED가 된 시각 (외부 시스템 조회 범위)
    printingStartedAt: ts(), // 처음 출력이 시작된 시각 (이후 취소 불가 — C4)
    remakeCount: integer().notNull().default(0), // 되돌림 횟수 (정의서 8.3)
    remakeChargeKrw: bigint({ mode: 'number' }).notNull().default(0), // 고객 귀책 추가 청구 누계 (공급가, C12)
    remakeChargeVatKrw: bigint({ mode: 'number' }).notNull().default(0),
    paymentStatus: paymentStatus().notNull().default('UNPAID'),
    itemsTotalKrw: bigint({ mode: 'number' }).notNull(),
    totalKrw: bigint({ mode: 'number' }).notNull(), // 공급가, 100원 반올림
    vatKrw: bigint({ mode: 'number' }).notNull(), // 청구 금액 = total + vat
    vatRate: numeric({ precision: 5, scale: 4 }).notNull(),
    currency: varchar({ length: 3 }).notNull().default('KRW'),
    reviewFlags: jsonb().$type<string[]>().notNull().default([]), // DUE_DATE_AT_RISK
    leadTimeBusinessDays: integer(),
    // 무통장 입금 기한(KST 날짜, 그날 23:59:59까지). 주문 때 달력으로 정해 저장한다 → 달력이 바뀌어도 그대로.
    // 이 칸이 생기기 전 주문은 null이고 조회 때 같은 규칙으로 계산한다
    paymentDueDate: date({ mode: 'date' }),
    dfmWarnAcknowledgedAt: ts(), // 고객이 DFM WARN을 확인하고 주문한 시각. WARN이 없으면 null (정의서 8.3)
    // 05-3 주문 정보 (S15P31D110-287). 지금은 선택 — 보내면 받는 분·연락처·우편번호·주소는 함께, 배송 개인정보 동의 시각 필수.
    // 탈퇴하면 배송 칸만 지우고 동의 시각은 남긴다 (ERD 5.11)
    recipientName: varchar({ length: 50 }),
    recipientPhone: varchar({ length: 20 }),
    shippingPostalCode: varchar({ length: 5 }),
    shippingAddress1: varchar({ length: 200 }),
    shippingAddress2: varchar({ length: 200 }),
    shippingNote: varchar({ length: 200 }), // 배송 요청
    shippingPrivacyAgreedAt: ts(),
    // 진행 알림(출력 시작·제작 완료·출고) 수신 동의. 주문 접수·결제·환불·재제작 청구·취소·반려 메일은 거래 안내라 동의와 상관없이 보낸다
    statusNotifications: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    index('orders_customer_id_idx').on(t.customerId),
    check(
      'orders_shipping_complete',
      sql`(${t.recipientName} IS NULL) = (${t.recipientPhone} IS NULL)
        AND (${t.recipientName} IS NULL) = (${t.shippingPostalCode} IS NULL)
        AND (${t.recipientName} IS NULL) = (${t.shippingAddress1} IS NULL)
        AND (${t.recipientName} IS NOT NULL OR (${t.shippingAddress2} IS NULL AND ${t.shippingNote} IS NULL))
        AND (${t.recipientName} IS NULL OR ${t.shippingPrivacyAgreedAt} IS NOT NULL)`,
    ),
    foreignKey({
      name: 'orders_quote_revision_fk',
      columns: [t.quoteId, t.quoteRevisionId],
      foreignColumns: [quoteRevisions.quoteId, quoteRevisions.id],
    }),
  ],
);

/** ERD 6장 주문 품목 = 제작 지시 (리비전 품목에서 복사). 상태 없음, 재제작 횟수만 */
export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    itemNo: varchar({ length: 28 }).notNull().unique(), // ORD-261020-0003-01 (전체 번호)
    orderId: uuid()
      .notNull()
      .references(() => orders.id),
    quoteRevisionItemId: uuid()
      .notNull()
      .references(() => quoteRevisionItems.id),
    fileId: uuid()
      .notNull()
      .references(() => uploadedFiles.id),
    outputMeshAnalysisId: uuid().references(() => meshAnalyses.id), // 출력 파일을 정하는 결과
    materialCode: varchar({ length: 32 }).notNull(),
    quantity: integer().notNull(),
    layerHeightMm: numeric({ precision: 4, scale: 2 }).notNull(),
    finishCodes: varchar({ length: 32 }).array().notNull(),
    orientation: orientation().notNull(),
    requestedDueDate: date({ mode: 'date' }),
    unitPriceKrw: integer().notNull(),
    quantityDiscountRate: numeric({ precision: 5, scale: 4 }).notNull(),
    pricingSource: pricingSource().notNull(),
    lineFixedCostKrw: integer().notNull(),
    lineTotalKrw: bigint({ mode: 'number' }).notNull(),
    currency: varchar({ length: 3 }).notNull().default('KRW'),
    remakeCount: integer().notNull().default(0), // 이 품목이 재제작된 횟수 (C12)
    acknowledgedWarnRules: dfmRuleCode().array().notNull().default([]), // 고객이 확인한 WARN 항목 (재제작 귀책 판단 근거, 정의서 8.3)
    externalRef: varchar({ length: 64 }), // 사내 파트넘버 예비 (정의서 9.1)
  },
  (t) => [index('order_items_order_id_idx').on(t.orderId)],
);

/**
 * ERD 6장 주문 상태 이력 (append-only, 정의서 8.3). UPDATE·DELETE는 트리거로 차단 (마이그레이션 SQL).
 * 외부 시스템 경로는 정의서 9.4 하나뿐이며 품목 이벤트는 없다.
 */
export const orderStatusEvents = pgTable(
  'order_status_events',
  {
    id: id(),
    orderId: uuid()
      .notNull()
      .references(() => orders.id),
    seq: integer().notNull(), // 주문별 순번
    fromStatus: orderStatus(),
    toStatus: orderStatus().notNull(),
    applied: boolean().notNull(), // false면 반영 안 함 (늦은·중복 보고)
    notAppliedReason: notAppliedReason(),
    isRollback: boolean().notNull().default(false),
    rollbackItemNos: jsonb().$type<string[]>(), // 재제작 품목 번호(전체 문자열). 생략하면 전 품목
    fault: remakeFault(), // 되돌림의 귀책 (되돌림 필수, C12)
    remakeChargeKrw: bigint({ mode: 'number' }), // 고객 귀책 추가 청구액 (공급가, 기본 = 재제작 품목 합계). 회사 귀책은 null
    remakeDueDate: date({ mode: 'date' }), // 고객 귀책 재제작의 다시 계산한 예상 납기 (정의서 8.3 "납기 고객 부담")
    reason: text(),
    actorType: actorType().notNull(),
    actorUserId: uuid().references(() => users.id),
    serviceClientId: uuid().references(() => serviceClients.id),
    source: eventSource().notNull(), // 서버가 요청 주체로 정함
    occurredAt: ts().notNull(), // 외부 시스템만 직접 보냄, 그 외는 서버 시각
    recordedAt: createdAt(),
  },
  (t) => [
    unique('order_status_events_order_seq_uq').on(t.orderId, t.seq),
    check(
      'order_status_events_rollback_fault',
      sql`NOT ${t.isRollback} OR ${t.fault} IS NOT NULL`,
    ),
    // 추가 청구액·재제작 납기는 고객 귀책 되돌림에만, 그때는 둘 다 필수
    check(
      'order_status_events_customer_fault_charge',
      sql`coalesce(${t.fault} = 'CUSTOMER', false) = (${t.remakeChargeKrw} IS NOT NULL)
        AND coalesce(${t.fault} = 'CUSTOMER', false) = (${t.remakeDueDate} IS NOT NULL)`,
    ),
  ],
);

/** ERD 7장 결제·환불 기록 (행 추가만). MVP는 운영자 수동 확인 */
export const payments = pgTable('payments', {
  id: id(),
  orderId: uuid()
    .notNull()
    .references(() => orders.id),
  kind: paymentKind().notNull(),
  purpose: paymentPurpose().notNull().default('ORDER'), // REMAKE = 고객 귀책 재제작 추가 청구 (C12)
  provider: paymentProvider().notNull().default('MANUAL'),
  method: varchar({ length: 40 }), // 계좌이체 등
  status: paymentResult().notNull(),
  amountKrw: bigint({ mode: 'number' }).notNull(), // 부가세 포함 청구 금액
  currency: varchar({ length: 3 }).notNull().default('KRW'),
  providerRef: varchar({ length: 128 }),
  memo: text(),
  confirmedBy: uuid().references(() => users.id), // 운영자 확인 시
  occurredAt: ts().notNull(),
  createdAt: createdAt(),
});

/** ERD 7장 멱등성 키. 업무 트랜잭션 안에서 응답을 저장 (owner_token 조건부 갱신) */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    scopeType: idempotencyScope().notNull(),
    scopeId: uuid().notNull(), // users.id | guest_sessions.id | service_clients.id
    key: varchar({ length: 128 }).notNull(),
    requestHash: char({ length: 64 }).notNull(), // 메서드 + 경로 + 본문의 해시
    status: idempotencyStatus().notNull().default('IN_PROGRESS'),
    ownerToken: uuid().notNull(), // 처리 중인 요청의 식별자
    lockedUntil: ts().notNull(), // IN_PROGRESS 점유 만료
    responseStatus: integer(),
    responseBody: jsonb().$type<unknown>(),
    createdAt: createdAt(),
    expiresAt: ts().notNull(), // 생성(넘겨받으면 그때) + 24시간
  },
  (t) => [primaryKey({ columns: [t.scopeType, t.scopeId, t.key] })],
);

/** ERD 7장 이메일 알림. 업무 트랜잭션 안에서 PENDING으로 생성, 발송기가 점유(send_token) */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    orderId: uuid().references(() => orders.id),
    quoteId: uuid().references(() => quotes.id),
    channel: notificationChannel().notNull().default('EMAIL'),
    template: varchar({ length: 40 }).notNull(),
    recipientEmail: varchar({ length: 255 }).notNull(), // 발송 당시 주소 (탈퇴 시 익명화)
    dedupeKey: varchar({ length: 160 }).notNull().unique(),
    status: notificationStatus().notNull().default('PENDING'),
    leaseUntil: ts(),
    sendToken: uuid(),
    attempts: integer().notNull().default(0), // 최대 5번
    lastError: text(),
    nextAttemptAt: ts(),
    createdAt: createdAt(),
    sentAt: ts(),
  },
  // 발송기가 5초마다 보낼 알림을 찾는다 (ERD 7.4 집기). 보낸·실패한 알림이 쌓여도 안 커짐
  (t) => [
    index('notifications_due_idx')
      .on(t.createdAt, t.id)
      .where(sql`${t.status} IN ('PENDING', 'SENDING')`),
  ],
);

/**
 * 메일에 붙인 PDF 저장본 (ERD 7.4 첨부, S15P31D110-362). 처음 보낼 때 만들고, 재시도·재발송은 이 파일을 그대로 보낸다.
 * 30일 뒤 매일 정리, 회원 탈퇴 때 바로 지운다(받는 분 이름이 들어 있음)
 */
export const notificationDocuments = pgTable(
  'notification_documents',
  {
    notificationId: uuid()
      .primaryKey()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    fileName: varchar({ length: 80 }).notNull(),
    content: bytea().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('notification_documents_created_at_idx').on(t.createdAt)],
);

/** ERD 7장 발번: KST 업무일자별 카운터 (upsert … RETURNING) */
export const dailySequences = pgTable(
  'daily_sequences',
  {
    prefix: varchar({ length: 8 }).notNull(), // Q | ORD
    bizDate: date({ mode: 'date' }).notNull(),
    lastValue: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.prefix, t.bizDate] })],
);
