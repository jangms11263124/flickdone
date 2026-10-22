import {
  applyDecorators,
  HttpStatus,
  Injectable,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { ApiErrors } from '../common/openapi';

export const CSRF_HEADER = 'X-Requested-With';

/**
 * 쿠키를 받거나 쓰는 요청의 CSRF 방어 (docs/api.md 0장 인증): SameSite=Strict 쿠키에 더해 사용자 지정 헤더를 요구한다.
 * 다른 사이트의 폼·링크는 이 헤더를 붙일 수 없고, 스크립트로 붙이면 CORS 사전 요청에서 막힌다. 값은 비어 있지만 않으면 된다.
 * 회원·비회원 겸용 API는 Authorization이 없을 때(쿠키로 인증할 때)만 이 함수를 부른다
 */
export function assertCsrfHeader(req: Request): void {
  if (!req.header(CSRF_HEADER)) {
    throw new ApiError(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      `${CSRF_HEADER} 헤더가 필요합니다`,
    );
  }
}

@Injectable()
export class CsrfHeaderGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    assertCsrfHeader(context.switchToHttp().getRequest<Request>());
    return true;
  }
}

/** 언제나 쿠키로 인증하거나 쿠키를 내려주는 API(가입·로그인·refresh·logout)에 붙인다: 헤더가 없으면 `403 FORBIDDEN` */
export const RequireCsrfHeader = () =>
  applyDecorators(
    UseGuards(CsrfHeaderGuard),
    ApiHeader({
      name: CSRF_HEADER,
      required: true,
      description: 'CSRF 방어. 비어 있지 않은 값',
      example: 'XMLHttpRequest',
    }),
    ApiErrors({ 403: `FORBIDDEN (${CSRF_HEADER} 헤더 없음)` }),
  );
