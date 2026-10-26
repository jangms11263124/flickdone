import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import {
  fileResponseSchema,
  uploadUrlRequestSchema,
  uploadUrlResponseSchema,
} from './files.schema';
import { FilesService } from './files.service';

/** docs/api.md 3장 파일·형상 분석 (회원 Authorization 또는 비회원 세션 쿠키) */
@ApiTags('파일')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Requested-With',
  required: false,
  description: '비회원 세션 쿠키로 요청할 때 필수 (XMLHttpRequest)',
})
@ApiErrors({
  401: 'GUEST_SESSION_REQUIRED (로그인·비회원 세션 없음) / UNAUTHORIZED',
  403: 'FORBIDDEN (X-Requested-With 없음, 고객이 아닌 계정의 업로드)',
  404: 'NOT_FOUND (없거나 남의 파일)',
})
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post('upload-url')
  @ApiBody({ schema: openApiSchema(uploadUrlRequestSchema) })
  @ApiResponse({
    status: 201,
    description: '서명 PUT URL(5분). PUT의 Content-Type은 contentType 값',
    schema: openApiSchema(uploadUrlResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'UNSUPPORTED_FILE_FORMAT / VALIDATION_FAILED',
    413: 'FILE_TOO_LARGE (100MB 초과)',
    429: 'RATE_LIMITED (details.reason: GUEST_FILE_LIMIT · RATE_LIMIT)',
    503: 'STORAGE_UNAVAILABLE',
  })
  createUploadUrl(@Req() request: Request, @Body() body: unknown) {
    return this.files.createUploadUrl(request, body);
  }

  @Post(':fileId/complete')
  @HttpCode(200)
  @ApiOkResponse({ schema: openApiSchema(fileResponseSchema, 'output') })
  @ApiErrors({
    400: 'UNSUPPORTED_FILE_FORMAT',
    409: 'UPLOAD_NOT_FOUND (PUT이 끝나지 않음)',
    410: 'FILE_DELETED',
    413: 'FILE_TOO_LARGE',
    503: 'STORAGE_UNAVAILABLE (Retry-After 뒤 같은 요청을 다시)',
  })
  complete(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.files.complete(request, fileId);
  }

  @Get(':fileId')
  @ApiOkResponse({ schema: openApiSchema(fileResponseSchema, 'output') })
  get(@Req() request: Request, @Param('fileId') fileId: string) {
    return this.files.get(request, fileId);
  }
}
