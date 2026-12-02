import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { configureHttp } from '../src/common/openapi';

/**
 * 코드에서 만든 OpenAPI 문서가 `/api/docs-json`으로 나오고, zod 스키마가 요청·응답·에러 형식에 들어가는지 확인한다.
 * DB에 접속하지 않는다.
 */
type Doc = {
  openapi: string;
  components: { securitySchemes: Record<string, unknown> };
  paths: Record<string, Record<string, OperationDoc>>;
};
type OperationDoc = {
  requestBody?: {
    content: Record<string, { schema: { required?: string[] } }>;
  };
  responses: Record<string, { content?: Record<string, { schema: unknown }> }>;
  security?: Record<string, unknown>[];
  parameters?: { name: string; in: string; required?: boolean }[];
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
    configureHttp(app); // main.ts와 같은 설정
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
      'name',
      'phone',
      'agreements',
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

  // 본문 없는 성공 응답: 204, 그리고 재설정 메일 요청 202(계정이 있든 없든 같은 빈 응답, docs/api.md 2장)
  const bodyless = (path: string, status: string) =>
    status === '204' ||
    (path === '/api/v1/auth/password-reset' && status === '202');

  it('모든 API의 성공 응답(204 제외)에 본문 스키마가 있다 (새 라우트도 자동 검사)', () => {
    const missing: string[] = [];
    for (const [path, ops] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        const success = Object.keys(op.responses).filter((s) =>
          s.startsWith('2'),
        );
        if (success.length === 0) {
          missing.push(`${method} ${path} (성공 응답 없음)`);
        }
        for (const status of success.filter((s) => !bodyless(path, s))) {
          const content = op.responses[status]?.content;
          // SSE(GET /quotes/{quoteNo}/events)는 JSON 대신 이벤트 스트림, 견적서·주문서는 PDF
          if (
            !content?.['application/json']?.schema &&
            !content?.['text/event-stream']?.schema &&
            !content?.['application/pdf']?.schema
          ) {
            missing.push(`${method} ${path} ${status}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('본문을 받는 API에는 요청 스키마가 있다', () => {
    for (const path of [
      '/api/v1/auth/signup',
      '/api/v1/auth/login',
      '/api/v1/orders/{orderNo}/status-events',
    ]) {
      expect(doc.paths[path]?.post?.requestBody).toBeDefined();
    }
  });

  it('쿠키를 받거나 쓰는 인증 API는 CSRF 헤더(필수)와 403이 문서에 있다', () => {
    for (const path of [
      '/api/v1/auth/signup',
      '/api/v1/auth/login',
      '/api/v1/auth/refresh',
      '/api/v1/auth/logout',
    ]) {
      const op = doc.paths[path]?.post;
      expect(op?.parameters).toContainEqual(
        expect.objectContaining({
          name: 'X-Requested-With',
          in: 'header',
          required: true,
        }),
      );
      expect(op?.responses['403']).toBeDefined();
    }
  });

  it('API가 가리키는 인증 방식은 모두 문서에 선언돼 있다', () => {
    const declared = Object.keys(doc.components.securitySchemes);
    const used = Object.values(doc.paths)
      .flatMap((ops) => Object.values(ops))
      .flatMap((op) => op.security ?? [])
      .flatMap((requirement) => Object.keys(requirement));
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(declared).toContain(name);
  });
});
