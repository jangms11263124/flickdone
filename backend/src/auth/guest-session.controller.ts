import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { CSRF_HEADER } from './csrf.guard';
import {
  claimResponseSchema,
  claimSchema,
  GuestSessionService,
} from './guest-session.service';

@ApiTags('인증')
@Controller('guest-session')
export class GuestSessionController {
  constructor(private readonly guests: GuestSessionService) {}

  @Post()
  @HttpCode(204)
  @ApiOperation({
    summary:
      '비회원 세션 시작: 유효한 쿠키면 그대로, 없으면 새로 만들어 쿠키 발급. 로그인 상태면 아무것도 안 함',
  })
  @ApiHeader({
    name: CSRF_HEADER,
    required: false,
    description: 'Authorization이 없으면 필수 (비어 있지 않은 값)',
  })
  @ApiNoContentResponse({ description: '비회원 세션 쿠키 (httpOnly)' })
  @ApiErrors({
    403: `FORBIDDEN (${CSRF_HEADER} 헤더 없음)`,
    429: 'RATE_LIMITED (새 세션 IP당 1시간 60번)',
  })
  start(@Req() req: Request) {
    return this.guests.start(req);
  }

  @Post('claim')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      '로그인·가입 직후 비회원 세션의 견적과 연결된 파일·견적을 계정으로 이동 (번호 유지)',
  })
  @ApiBody({ schema: openApiSchema(claimSchema) })
  @ApiOkResponse({ schema: openApiSchema(claimResponseSchema, 'output') })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN (운영자·관리자 계정)',
    404: 'NOT_FOUND (세션에 없는 견적)',
    409: 'GUEST_SESSION_NOT_CLAIMABLE (쿠키 없음·만료·닫힌 세션)',
  })
  claim(@Req() req: Request, @Body() body: unknown) {
    return this.guests.claim(req, body);
  }
}
