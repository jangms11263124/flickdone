import { applyDecorators, type INestApplication } from '@nestjs/common';
import {
  ApiResponse,
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { z } from 'zod';

// @nestjs/swagger가 SchemaObject 타입을 내보내지 않아 ApiResponse 옵션에서 꺼낸다
type SchemaObject = Extract<
  NonNullable<Parameters<typeof ApiResponse>[0]>,
  { schema?: unknown }
>['schema'];

/**
 * zod 스키마 → OpenAPI 3.0 스키마. 요청 검증에 쓰는 스키마를 그대로 문서에 넘겨 두 번 적지 않는다.
 * 요청은 변환 전(input) 모양, 응답은 변환 후(output) 모양.
 */
export function openApiSchema(
  schema: z.ZodType,
  io: 'input' | 'output' = 'input',
): NonNullable<SchemaObject> {
  const json = z.toJSONSchema(schema, { target: 'openapi-3.0', io });
  // Sonar는 불필요한 단언으로 보지만, 빼면 exactOptionalPropertyTypes에서 TS2375 컴파일 오류
  return json as NonNullable<SchemaObject>; // NOSONAR
}

/** docs/api.md 0장 에러 형식 */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()),
  }),
});

/** 실패 응답 설명: `@ApiErrors({ 409: 'EMAIL_ALREADY_EXISTS', 429: 'RATE_LIMITED' })` */
export const ApiErrors = (codes: Record<number, string>) =>
  applyDecorators(
    ...Object.entries(codes).map(([status, description]) =>
      ApiResponse({
        status: Number(status),
        description,
        schema: openApiSchema(errorResponseSchema, 'output'),
      }),
    ),
  );

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('오리누 API')
    .setDescription(
      '규칙·처리 순서는 docs/api.md, 이 문서는 구현된 API의 요청·응답 형식 (코드에서 자동 생성)',
    )
    .setVersion('v1')
    .addBearerAuth()
    // 스킴 이름도 refresh_token으로 맞춤 (@ApiCookieAuth('refresh_token')가 이 이름을 가리킴)
    .addCookieAuth(
      'refresh_token',
      { type: 'apiKey', in: 'cookie' },
      'refresh_token',
    )
    // 운영자 · 관리자 refresh 쿠키. 고객 쿠키와 나눠 한 브라우저에서 두 로그인을 함께 유지한다 (X-Auth-Audience)
    .addCookieAuth(
      'refresh_token_staff',
      { type: 'apiKey', in: 'cookie' },
      'refresh_token_staff',
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** 앱 공통 HTTP 설정: 전역 prefix + `/api/docs`(화면)·`/api/docs-json`(원본). main·문서 내보내기·테스트가 같이 씀 */
export function configureHttp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1');
  setupOpenApi(app);
}

function setupOpenApi(app: INestApplication): void {
  SwaggerModule.setup('api/docs', app, () => buildOpenApiDocument(app), {
    jsonDocumentUrl: 'api/docs-json',
  });
}
