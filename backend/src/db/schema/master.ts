import { sql } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { id, ts } from './common';
import { finishPricingType, policySettingKey, policyStatus } from './enums';
import { users } from './users';

/** ERD 8장 장비. MVP는 활성 1대 (PRICING.default_machine_code) */
export const machineProfiles = pgTable('machine_profiles', {
  id: id(),
  code: varchar({ length: 32 }).notNull().unique(), // SLA_F4
  name: varchar({ length: 100 }).notNull(),
  buildXMm: integer().notNull(),
  buildYMm: integer().notNull(),
  buildZMm: integer().notNull(),
  setupSeconds: integer().notNull(),
  hourlyRateKrw: integer().notNull(),
  layerHeightsMm: numeric({ precision: 4, scale: 2 }).array().notNull(),
  defaultLayerHeightMm: numeric({ precision: 4, scale: 2 }).notNull(),
  active: boolean().notNull().default(true),
});

/** ERD 8장 재질. min_wall_mm은 재질별 WARN 기준 (회사 답변 A1) */
export const materials = pgTable('materials', {
  id: id(),
  code: varchar({ length: 32 }).notNull().unique(), // STD_GREY
  name: varchar({ length: 100 }).notNull(),
  pricePerCm3Krw: integer().notNull(),
  densityGCm3: numeric({ precision: 6, scale: 3 }).notNull(),
  supportFactor: numeric({ precision: 5, scale: 3 }).notNull(),
  minWallMm: numeric({ precision: 4, scale: 2 }).notNull(),
  secPerLayer: jsonb().$type<Record<string, number>>().notNull(), // 레이어 두께 소수 2자리 문자열('0.05', '0.10') → 초
  active: boolean().notNull().default(true),
});

/** ERD 8장 후공정. PER_ITEM은 품목당 1회(B5), PER_SURFACE는 개당 표면적 기준 */
export const finishes = pgTable('finishes', {
  id: id(),
  code: varchar({ length: 32 }).notNull().unique(), // SANDING
  name: varchar({ length: 100 }).notNull(),
  required: boolean().notNull().default(false),
  pricingType: finishPricingType().notNull(),
  baseKrw: integer().notNull().default(0),
  krwPerCm2: integer().notNull().default(0),
  overhangMultiplier: numeric({ precision: 4, scale: 2 })
    .notNull()
    .default('1'),
  leadTimeAddDays: integer().notNull().default(0),
  active: boolean().notNull().default(true),
});

export const materialFinishes = pgTable(
  'material_finishes',
  {
    materialId: uuid()
      .notNull()
      .references(() => materials.id),
    finishId: uuid()
      .notNull()
      .references(() => finishes.id),
  },
  (t) => [primaryKey({ columns: [t.materialId, t.finishId] })],
);

/** ERD 8장 정책 설정 (PRICING | RAG | DFM | REVIEW | CALENDAR | ORDER). 값은 jsonb */
export const policySettings = pgTable('policy_settings', {
  key: policySettingKey().primaryKey(),
  value: jsonb().$type<Record<string, unknown>>().notNull(),
  updatedBy: uuid().references(() => users.id),
  updatedAt: ts().notNull().defaultNow(),
});

/** ERD 8장 정책 버전. 저장 요청 1번 = 버전 1개, 활성은 최대 1개 */
export const pricingPolicies = pgTable(
  'pricing_policies',
  {
    id: id(),
    version: varchar({ length: 40 }).notNull().unique(),
    status: policyStatus().notNull(),
    snapshot: jsonb().$type<Record<string, unknown>>().notNull(), // 편집용 테이블 전체 사본
    changeNote: text(),
    publishedBy: uuid().references(() => users.id),
    effectiveFrom: ts().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('pricing_policies_active_uq')
      .on(t.status)
      .where(sql`${t.status} = 'ACTIVE'`),
  ],
);
