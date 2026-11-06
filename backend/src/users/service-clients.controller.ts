import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { z } from 'zod';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import {
  issueServiceClientSchema,
  issuedServiceClientSchema,
  serviceClientListSchema,
  serviceClientSchema,
} from './service-clients.schema';
import { ServiceClientsService } from './service-clients.service';

const authErrors = ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN (관리자만)',
});

@ApiTags('외부 시스템')
@ApiBearerAuth()
@Controller('admin/service-clients')
export class ServiceClientsController {
  constructor(private readonly clients: ServiceClientsService) {}

  @Post()
  @RequireRoles('ADMIN')
  // 응답에 토큰 원문이 있어 어디에도 남기지 않는다
  @Header('Cache-Control', 'no-store')
  @ApiBody({ schema: openApiSchema(issueServiceClientSchema) })
  @ApiCreatedResponse({
    description:
      '토큰 발급. 토큰 원문은 이 응답에서 한 번만 보여 주고 DB에는 해시만 저장한다. 같은 요청을 다시 보내면 토큰이 하나 더 생긴다',
    schema: openApiSchema(issuedServiceClientSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 400: 'VALIDATION_FAILED' })
  issue(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(issueServiceClientSchema))
    body: z.infer<typeof issueServiceClientSchema>,
  ) {
    return this.clients.issue(user, body);
  }

  @Get()
  @RequireRoles('ADMIN')
  @ApiOkResponse({
    description: '폐기한 것까지 만든 순서로. 토큰·해시는 없다',
    schema: openApiSchema(serviceClientListSchema, 'output'),
  })
  @authErrors
  list() {
    return this.clients.list();
  }

  @Post(':clientId/revoke')
  @HttpCode(200)
  @RequireRoles('ADMIN')
  @ApiOkResponse({
    description:
      '폐기. 그 토큰은 다음 요청부터 401. 이미 폐기했으면 처음 폐기 시각 그대로. 주소에는 토큰이 아니라 clientId를 쓴다',
    schema: openApiSchema(serviceClientSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 404: 'NOT_FOUND' })
  revoke(@CurrentUser() user: AuthUser, @Param('clientId') clientId: string) {
    return this.clients.revoke(user, clientId);
  }
}
