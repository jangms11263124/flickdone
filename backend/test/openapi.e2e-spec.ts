import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { setupOpenApi } from '../src/common/openapi';

/**
 * 코드에서 만든 OpenAPI 문서가 `/api/docs-json`으로 나오고, zod 스키마가 요청·응답·에러 형식에 들어가는지 확인한다.
 * DB에 접속하지 않는다.
 */
type Doc = {
  openapi: string;
  paths: Record<string, Record<string, OperationDoc>>;
};
type OperationDoc = {
  requestBody?: {
    content: Record<string, { schema: { required?: string[] } }>;
  };
  responses: Record<string, { content?: Record<string, { schema: unknown }> }>;
};

describe('OpenAPI 문서 (e2e)', () => {
  let app: INestApplication<App>;
  let doc: Doc;

  beforeAll(async () => {
    process.env.DATABASE_URL ||=
      'postgres://openapi:openapi@127.0.0.1:1/openapi';
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } =
      require('../src/app.module.js') as typeof import('../src/app.module.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    setupOpenApi(app);
    await app.init();
    const res = await request(app.getHttpServer())
      .get('/api/docs-json')
      .expect(200);
    doc = res.body as Doc;
  });

  afterAll(async () => {
    await app.close();
  });

  it('구현된 API가 전역 prefix와 함께 모두 나온다', () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/auth/signup',
        '/api/v1/auth/login',
        '/api/v1/auth/refresh',
        '/api/v1/auth/logout',
        '/api/v1/me',
        '/api/v1/health',
        '/api/v1/orders/{orderNo}/status-events',
      ]),
    );
  });

  it('요청 본문은 검증용 zod 스키마에서 나온다 (필수 필드 포함)', () => {
    const body = (path: string) =>
      doc.paths[path]?.post?.requestBody?.content['application/json']?.schema;
    expect(body('/api/v1/auth/signup')?.required).toEqual([
      'email',
      'password',
    ]);
    expect(body('/api/v1/orders/{orderNo}/status-events')?.required).toEqual([
      'toStatus',
    ]);
  });

  it('에러 응답은 공통 에러 형식 스키마', () => {
    const schema =
      doc.paths['/api/v1/auth/login']?.post?.responses['401']?.content?.[
        'application/json'
      ]?.schema;
    expect(schema).toMatchObject({
      properties: {
        error: { required: ['code', 'message', 'details'] },
      },
    });
  });
});
