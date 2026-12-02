import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { ZodBody } from '../common/validation';
import {
  addressListResponseSchema,
  addressResponseSchema,
  createAddressSchema,
  updateAddressSchema,
  type CreateAddressCommand,
  type UpdateAddressCommand,
} from './addresses.schema';
import { AddressesService } from './addresses.service';

const authErrors = {
  401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  403: 'FORBIDDEN (고객만)',
};

/**
 * 내 배송지 목록 (docs/api.md 2장 배송지). 고객만 쓰고 본인 것만 다룬다.
 * Authorization으로 인증하고 쿠키를 쓰지 않아 CSRF 헤더 검사 대상이 아니다 (docs/api.md 0장 인증)
 */
@ApiTags('인증·회원')
@ApiBearerAuth()
@Controller('me/addresses')
export class AddressesController {
  constructor(private readonly addresses: AddressesService) {}

  @Get()
  @RequireRoles('CUSTOMER')
  @ApiOkResponse({
    schema: openApiSchema(addressListResponseSchema, 'output'),
  })
  @ApiErrors(authErrors)
  list(@CurrentUser() user: AuthUser) {
    return this.addresses.list(user);
  }

  @Post()
  @RequireRoles('CUSTOMER')
  @ApiBody({ schema: openApiSchema(createAddressSchema) })
  @ApiCreatedResponse({
    schema: openApiSchema(addressResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    ...authErrors,
    409: 'ADDRESS_LIMIT_REACHED (details.limit)',
  })
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(createAddressSchema)) body: CreateAddressCommand,
  ) {
    return this.addresses.create(user, body);
  }

  @Patch(':addressId')
  @RequireRoles('CUSTOMER')
  @ApiBody({ schema: openApiSchema(updateAddressSchema) })
  @ApiOkResponse({ schema: openApiSchema(addressResponseSchema, 'output') })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    ...authErrors,
    404: 'NOT_FOUND (없거나 남의 배송지)',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('addressId') addressId: string,
    @Body(new ZodBody(updateAddressSchema)) body: UpdateAddressCommand,
  ) {
    return this.addresses.update(user, addressId, body);
  }

  @Delete(':addressId')
  @HttpCode(204)
  @RequireRoles('CUSTOMER')
  @ApiNoContentResponse({
    description:
      '배송지 삭제. 기본 배송지를 지우면 가장 최근에 추가한 배송지가 기본이 된다',
  })
  @ApiErrors({ ...authErrors, 404: 'NOT_FOUND (없거나 남의 배송지)' })
  remove(
    @CurrentUser() user: AuthUser,
    @Param('addressId') addressId: string,
  ): Promise<void> {
    return this.addresses.remove(user, addressId);
  }
}
