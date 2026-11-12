import { integer, numeric, pgTable, text, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './common';

/** ERD 11장 작품 음성 안내. 지우지 않고 hidden_at으로 숨긴다. 숨긴 작품의 번호도 다시 쓰지 않는다 */
export const exhibits = pgTable('exhibits', {
  id: id(),
  publicId: varchar({ length: 24 }).notNull().unique(), // exh_xxxxxxxxxx
  number: integer().notNull().unique(), // 1~9999
  title: varchar({ length: 200 }).notNull(),
  artist: varchar({ length: 100 }), // 작자 미상이면 null (S15P31D110-374)
  description: text().notNull(),
  audioKey: varchar({ length: 64 }), // exhibits/<32hex>.mp3, 아직 안 올렸으면 null
  imageKey: varchar({ length: 64 }), // exhibits/<32hex>.jpg|png|webp, 사진 1장
  modelKey: varchar({ length: 64 }), // exhibits/<32hex>.stl|obj, mm 기준 출력 크기 그대로
  // 주문하기의 기본 견적 조건 (S15P31D110-359). 재질이 없으면 주문할 수 없다
  defaultMaterialCode: varchar({ length: 32 }),
  defaultFinishCodes: varchar({ length: 32 }).array().notNull().default([]),
  defaultLayerHeightMm: numeric({ precision: 4, scale: 2 }), // 생략 시 장비 기본값
  // 저작권 확인 근거(작가·사망 연도·사진/모델 출처 라이선스). 확인 시각이 있어야 주문할 수 있다
  rightsNote: text(),
  rightsConfirmedAt: ts(),
  hiddenAt: ts(),
  createdAt: createdAt(),
  updatedAt: ts().notNull().defaultNow(),
});
