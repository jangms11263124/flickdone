import {
  boolean,
  char,
  index,
  integer,
  pgTable,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt, id, ts } from './common';
import {
  consentKind,
  serviceScope,
  userRole,
  userStatus,
  userTokenPurpose,
} from './enums';

/** ERD 5장 회원. 탈퇴 시 개인정보 익명화(물리 삭제 없음) */
export const users = pgTable(
  'users',
  {
    id: id(),
    publicId: varchar({ length: 24 }).notNull().unique(),
    email: varchar({ length: 255 }).notNull().unique(), // 정규화(소문자·trim) 후 저장
    passwordHash: varchar({ length: 255 }), // 초대 수락 전 null
    name: varchar({ length: 100 }),
    phone: varchar({ length: 30 }),
    role: userRole().notNull(),
    status: userStatus().notNull(),
    tokenVersion: integer().notNull().default(0), // 역할·상태·비밀번호 변경, 탈퇴 시 +1
    createdAt: createdAt(),
    deletedAt: ts(),
  },
  (t) => [
    index('users_email_prefix_idx').on(t.email.op('varchar_pattern_ops')),
  ],
);

/** 가입 때 동의한 약관 (ERD 5.13). 개인정보가 없는 동의 근거라 탈퇴해도 지우지 않는다 */
export const userConsents = pgTable(
  'user_consents',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    kind: consentKind().notNull(),
    version: varchar({ length: 40 }).notNull(), // 동의 당시 서버의 약관 버전
    agreedAt: createdAt(),
  },
  (t) => [index('user_consents_user_idx').on(t.userId)],
);

/**
 * 회원이 저장해 둔 배송지 (ERD 5.14). 주문은 고른 값을 복사해 가므로(orders의 받는 분·배송지 칸) 여기를 고쳐도 지난 주문은 그대로다.
 * 개인정보라 삭제·탈퇴 때 행을 지운다 (물리 삭제, ERD 1.3 예외)
 */
export const userAddresses = pgTable(
  'user_addresses',
  {
    id: id(),
    publicId: varchar({ length: 24 }).notNull().unique(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    label: varchar({ length: 30 }), // 배송지 이름 (집·회사)
    recipientName: varchar({ length: 50 }).notNull(),
    recipientPhone: varchar({ length: 20 }).notNull(), // 숫자만 (orders.recipient_phone과 같음)
    postalCode: varchar({ length: 5 }).notNull(),
    address1: varchar({ length: 200 }).notNull(),
    address2: varchar({ length: 200 }).notNull(),
    note: varchar({ length: 200 }), // 배송 요청
    isDefault: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [
    index('user_addresses_user_idx').on(t.userId),
    // 회원당 기본 배송지는 하나
    uniqueIndex('user_addresses_default_uq')
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
);

/** 로그인 1번 = refresh 토큰 묶음 1개 (교체 순서 보장용 잠금 행) */
export const refreshFamilies = pgTable('refresh_families', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id),
  rememberMe: boolean().notNull().default(false), // 로그인 유지: true면 refresh 쿠키 14일 영속, false면 세션 쿠키·1일
  createdAt: createdAt(),
  revokedAt: ts(),
});

export const refreshTokens = pgTable('refresh_tokens', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id),
  familyId: uuid()
    .notNull()
    .references(() => refreshFamilies.id),
  tokenVersion: integer().notNull(), // 발급 시점의 users.token_version
  tokenHash: char({ length: 64 }).notNull().unique(), // sha256 hex
  expiresAt: ts().notNull(), // 발급 + 14일 (로그인 유지) 또는 + 1일
  usedAt: ts(), // 교체에 쓰인 시각
  graceUsedAt: ts(), // 30초 유예 재사용 (토큰당 1번)
  revokedAt: ts(),
});

/** 초대·비밀번호 재설정 토큰 (해시만 저장) */
export const userTokens = pgTable('user_tokens', {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id),
  purpose: userTokenPurpose().notNull(),
  tokenHash: char({ length: 64 }).notNull().unique(),
  expiresAt: ts().notNull(),
  createdAt: createdAt(), // 재설정 메일 시간당 횟수 계산
  usedAt: ts(),
  revokedAt: ts(),
});

/** 호출 제한 카운터 (API 인스턴스가 함께 보는 DB). key = {대상}:{주체 해시} */
export const rateLimitCounters = pgTable('rate_limit_counters', {
  counterKey: varchar({ length: 160 }).primaryKey(),
  windowStartedAt: ts().notNull(),
  count: integer().notNull().default(0),
});

/** 로그인 실패 제한. key = EMAIL:{해시} | IP:{해시} | EMAIL_IP:{해시} | DEVICE:{해시} */
export const loginAttempts = pgTable('login_attempts', {
  subjectKey: varchar({ length: 160 }).primaryKey(),
  failedCount: integer().notNull().default(0),
  windowStartedAt: ts().notNull(),
  delayUntil: ts(), // 이 시각 전 시도는 비밀번호 확인 없이 거부
});

/** ERD 5장 비회원 세션 (R4). 쿠키 토큰은 해시만 저장 */
export const guestSessions = pgTable('guest_sessions', {
  id: id(),
  tokenHash: char({ length: 64 }).notNull().unique(),
  createdAt: createdAt(),
  lastSeenAt: ts().notNull().defaultNow(),
  expiresAt: ts().notNull(), // 마지막 활동 + 30일
  claimedBy: uuid().references((): AnyPgColumn => users.id), // 가져간 사용자 (마지막)
  closedAt: ts(), // 남은 파일·견적이 없어 닫힘
  purgedAt: ts(), // 만료 30일 뒤 정리를 마침 (다시 훑지 않음)
});

/** ERD 7장 외부 시스템(MES) 서비스 토큰 */
export const serviceClients = pgTable('service_clients', {
  id: id(),
  publicId: varchar({ length: 24 }).notNull().unique(),
  name: varchar({ length: 100 }).notNull(),
  tokenHash: char({ length: 64 }).notNull().unique(),
  scopes: serviceScope().array().notNull(),
  revokedAt: ts(),
});
