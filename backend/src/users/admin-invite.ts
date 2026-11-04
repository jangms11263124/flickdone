import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { z } from 'zod';
import { inviteLink, issueUserToken } from '../auth/account-tokens';
import { normalizeEmail, publicId } from '../auth/auth-crypto';
import { uuidv7 } from '../common/uuid';
import { envSchema } from '../config/env';
import * as schema from '../db/schema';

/**
 * 첫 관리자 만들기: `pnpm --filter backend admin:invite -- <이메일>`.
 * 초대 대기(INVITED) ADMIN 계정을 만들고 수락 링크를 화면에 한 번 출력한다. 비밀번호는 수락 화면에서 정한다.
 * 이미 초대 대기 중인 관리자면 이전 링크를 폐기하고 새 링크를 만든다. 그 밖의 계정은 바꾸지 않는다
 */
async function main(): Promise<void> {
  const arg = process.argv.slice(2).find((a) => a !== '--'); // pnpm이 '--'를 그대로 넘기는 경우
  const email = z.email().safeParse(normalizeEmail(arg ?? '')).data;
  const url = process.env.DATABASE_URL;
  if (!email || !url) {
    console.error('사용법: DATABASE_URL=... admin:invite -- <이메일>');
    process.exitCode = 2;
    return;
  }
  const appOrigin = envSchema.shape.APP_ORIGIN.parse(
    process.env.APP_ORIGIN || undefined,
  );
  const pool = new Pool({ connectionString: url });
  try {
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    const token = await db.transaction(async (tx) => {
      await tx
        .insert(schema.users)
        .values({
          id: uuidv7(),
          publicId: publicId('usr'),
          email,
          role: 'ADMIN',
          status: 'INVITED',
        })
        .onConflictDoNothing({ target: schema.users.email });
      const [user] = await tx
        .select({
          id: schema.users.id,
          role: schema.users.role,
          status: schema.users.status,
        })
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .for('no key update');
      if (user?.role !== 'ADMIN' || user.status !== 'INVITED') return null;
      return issueUserToken(tx, user.id, 'INVITE');
    });
    if (!token) {
      console.error(
        '이미 있는 계정입니다. 초대 대기 중인 관리자만 링크를 다시 만듭니다',
      );
      process.exitCode = 1;
      return;
    }
    console.log(
      `관리자 초대 링크 (7일 동안 유효, 다시 보여 주지 않음):\n${inviteLink(appOrigin, token)}`,
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main();
}
