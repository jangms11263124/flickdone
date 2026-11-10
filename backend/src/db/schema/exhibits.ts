import { integer, pgTable, text, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './common';

/** ERD 11장 작품 음성 안내. 지우지 않고 hidden_at으로 숨긴다. 숨긴 작품의 번호도 다시 쓰지 않는다 */
export const exhibits = pgTable('exhibits', {
  id: id(),
  publicId: varchar({ length: 24 }).notNull().unique(), // exh_xxxxxxxxxx
  number: integer().notNull().unique(), // 1~9999
  title: varchar({ length: 200 }).notNull(),
  description: text().notNull(),
  audioKey: varchar({ length: 64 }), // exhibits/<32hex>.mp3, 아직 안 올렸으면 null
  hiddenAt: ts(),
  createdAt: createdAt(),
  updatedAt: ts().notNull().defaultNow(),
});
