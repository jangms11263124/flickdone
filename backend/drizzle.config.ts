import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { defineConfig } from 'drizzle-kit';

// drizzle-kit은 Nest 밖에서 돌므로 환경변수를 직접 읽는다 (루트 .env 또는 backend/.env)
// Nest와 같은 순서로 읽고, 이미 전달된 환경변수는 유지한다.
for (const envFile of ['.env', '../.env']) {
  if (existsSync(envFile)) loadEnvFile(envFile);
}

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
