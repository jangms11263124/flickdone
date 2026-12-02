import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * pgvector `vector` 컬럼. 차원은 AI 담당 확인 전까지 고정하지 않는다(정확 검색은 차원 없이 동작).
 * 근사 인덱스를 만들 때 차원을 정해 ALTER TYPE으로 올린다 (ERD 3장 임베딩).
 */
export const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => `[${value.join(',')}]`,
  fromDriver: (value) => value.slice(1, -1).split(',').map(Number),
});

/** 바이너리 (메일에 붙인 PDF 저장본, S15P31D110-362) */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/** 내부 PK. 값은 애플리케이션에서 UUIDv7로 생성한다 (정의서 9.1, docs/library-comparison.md) */
export const id = () => uuid().primaryKey();

/** timestamptz. 정의서 9.2: 일시는 UTC로 저장 */
export const ts = () => timestamp({ withTimezone: true, mode: 'date' });

export const createdAt = () => ts().notNull().defaultNow();
