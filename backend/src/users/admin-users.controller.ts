import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { z } from 'zod';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import { userRole, userStatus } from '../db/schema';
import {
  adminUserListResponseSchema,
  adminUserSchema,
  inviteBodySchema,
  updateUserBodySchema,
  userListQuerySchema,
} from './admin-users.schema';
import { AdminUsersService } from './admin-users.service';

const authErrors = ApiErrors({
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN',
});

/** 사용자 관리 (docs/api.md 9장). 관리자만 */
@ApiTags('사용자 관리')
@ApiBearerAuth()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @RequireRoles('ADMIN')
  @ApiQuery({ name: 'role', required: false, enum: userRole.enumValues })
  @ApiQuery({ name: 'status', required: false, enum: userStatus.enumValues })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'size', required: false, type: Number, example: 20 })
  @ApiOkResponse({
    description: '사용자 목록 (탈퇴 계정 제외, 최신순)',
    schema: openApiSchema(adminUserListResponseSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 400: 'VALIDATION_FAILED' })
  list(
    @Query(new ZodBody(userListQuerySchema))
    query: z.infer<typeof userListQuerySchema>,
  ) {
    return this.users.list(query);
  }

  @Post('invite')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(inviteBodySchema) })
  @ApiCreatedResponse({
    description:
      'INVITED 계정 생성 + 초대 메일 (링크 7일). 메일 발송이 실패해도 201 → 재초대',
    schema: openApiSchema(adminUserSchema, 'output'),
  })
  @authErrors
  @ApiErrors({ 400: 'VALIDATION_FAILED', 409: 'EMAIL_ALREADY_EXISTS' })
  invite(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(inviteBodySchema)) body: z.infer<typeof inviteBodySchema>,
  ) {
    return this.users.invite(user, body);
  }

  @Post(':userId/reinvite')
  @HttpCode(204)
  @RequireRoles('ADMIN')
  @ApiNoContentResponse({ description: '이전 링크 폐기 + 새 초대 메일' })
  @authErrors
  @ApiErrors({ 404: 'NOT_FOUND', 409: 'INVALID_STATUS_TRANSITION' })
  async reinvite(
    @CurrentUser() user: AuthUser,
    @Param('userId') userId: string,
  ): Promise<void> {
    await this.users.reinvite(user, userId);
  }

  @Patch(':userId')
  @RequireRoles('ADMIN')
  @ApiBody({ schema: openApiSchema(updateUserBodySchema) })
  @ApiOkResponse({
    description:
      '바뀌면 대상의 토큰이 모두 무효 → 다음 요청부터 반영 (수락 전 계정의 역할만 바꾸면 초대 링크는 유지). 같은 값이면 그대로',
    schema: openApiSchema(adminUserSchema, 'output'),
  })
  @authErrors
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    404: 'NOT_FOUND',
    409: 'ROLE_CHANGE_NOT_ALLOWED · INVALID_STATUS_TRANSITION · LAST_ADMIN (자기 자신)',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('userId') userId: string,
    @Body(new ZodBody(updateUserBodySchema))
    body: z.infer<typeof updateUserBodySchema>,
  ) {
    return this.users.update(user, userId, body);
  }
}
