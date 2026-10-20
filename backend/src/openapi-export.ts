/**
 * OpenAPI 문서를 JSON 파일로 내보낸다 (산출물 제출용). 서버를 띄우지 않고 문서만 만든다.
 *
 *   pnpm --filter backend openapi:export [출력 경로, 기본 ../docs/openapi.json]
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';

async function main(): Promise<void> {
  // 문서만 만들고 DB에 접속하지 않으므로 필수 환경변수가 비어 있으면 자리만 채운다
  process.env.DATABASE_URL ||= 'postgres://openapi:openapi@127.0.0.1:1/openapi';
  process.env.JWT_SECRET ||= 'openapi-export-only-not-a-real-secret';
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { AppModule } =
    require('./app.module') as typeof import('./app.module');
  const { buildOpenApiDocument, configureHttp } =
    require('./common/openapi') as typeof import('./common/openapi');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const app = await NestFactory.create(AppModule, { logger: false });
  configureHttp(app); // main과 같은 prefix·문서 설정
  const out = resolve(process.argv[2] ?? '../docs/openapi.json');
  writeFileSync(out, `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`);
  await app.close();
  console.log(`OpenAPI 문서: ${out}`);
}

void main();
