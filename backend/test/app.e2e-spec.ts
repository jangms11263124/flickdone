import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { App } from 'supertest/types';
import request from 'supertest';
import type { ErrorBody } from '../src/common/api-error';

/**
 * 실제 PostgreSQL이 필요하다 (infra/docker-compose.yml).
 * DATABASE_URL이 없으면 건너뛴다. AppModule은 import 시점에 환경변수를 검증하므로 안에서 불러온다(jest CJS라 require).
 */
const hasDb = Boolean(process.env.DATABASE_URL);
const describeIfDb = hasDb ? describe : describe.skip;

describeIfDb('GET /api/v1/health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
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

  it('DB가 살아 있으면 200 + status ok (저장소는 .env에 설정이 있을 때만 확인)', () => {
    const storage = process.env.STORAGE_ENDPOINT ? 'ok' : 'not_configured';
    return request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect({ status: 'ok', checks: { db: 'ok', storage } });
  });

  it('깨진 JSON은 400, 너무 큰 본문은 413 (둘 다 공통 에러 형식)', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{bad')
      .expect(400)
      .expect((res) =>
        expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED'),
      );
    await request(server)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(200_000) }))
      .expect(413)
      .expect((res) =>
        expect((res.body as ErrorBody).error.code).toBe('VALIDATION_FAILED'),
      );
  });

  it('없는 경로는 공통 에러 형식의 404', () => {
    return request(app.getHttpServer())
      .get('/api/v1/no-such-path')
      .expect(404)
      .expect({
        error: { code: 'NOT_FOUND', message: '찾을 수 없습니다', details: {} },
      });
  });
});
