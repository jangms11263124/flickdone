import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../../src/db/schema';

/** 지정한 로컬 서버에 일회용 DB를 만든다. 기존 개발 DB의 테이블은 변경하지 않는다. */
export async function createLocalTestDatabase() {
  if (!process.env.DATABASE_URL)
    throw new Error('로컬 테스트 DATABASE_URL이 필요합니다.');
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('주문 통합 테스트는 로컬 PostgreSQL에서만 실행합니다.');
  }
  const name = `order_review_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: url.toString() });
  let pool: Pool | undefined;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    url.pathname = `/${name}`;
    pool = new Pool({
      connectionString: url.toString(),
      options: '-c timezone=UTC -c lock_timeout=10000',
    });
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    const directory = resolve(__dirname, '../../drizzle');
    for (const file of readdirSync(directory)
      .filter((file) => {
        const first = file.charAt(0);
        return (
          first >= '0' &&
          first <= '9' &&
          file.endsWith('.sql') &&
          !['\n', '\r', '\u2028', '\u2029'].some((lineBreak) =>
            file.includes(lineBreak),
          )
        );
      })
      .sort()) {
      await pool.query(readFileSync(resolve(directory, file), 'utf8'));
    }
  } catch (error) {
    await pool?.end();
    if (created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
    throw error;
  }
  const activePool = pool;
  return {
    pool: activePool,
    db: drizzle(activePool, { schema, casing: 'snake_case' }),
    dispose: async () => {
      try {
        await activePool.end();
        await admin.query(`DROP DATABASE "${name}"`);
      } finally {
        await admin.end();
      }
    },
  };
}
