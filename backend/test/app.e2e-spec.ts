import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { App } from 'supertest/types';
import request from 'supertest';

/**
 * 실제 PostgreSQL이 필요하다 (infra/docker-compose.yml).
 * DATABASE_URL이 없으면 건너뛴다. AppModule은 import 시점에 환경변수를 검증하므로 안에서 불러온다.
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb('GET /api/v1/health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const { AppModule } =
      (await import('../src/app.module')) as typeof import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('DB가 살아 있으면 200 + status ok', () => {
    return request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect({ status: 'ok', checks: { db: 'ok' } });
  });
});
