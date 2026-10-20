import { defineConfig } from 'drizzle-kit';

// drizzle-kit은 Nest 밖에서 돌므로 환경변수를 직접 읽는다 (루트 .env 또는 backend/.env)
const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error(
    'DATABASE_URL이 없습니다. 루트 .env.example을 복사해 .env를 만드세요.',
  );
}

export default defineConfig({
  dialect: 'postgresql',
  casing: 'snake_case',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
