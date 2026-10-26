import {
  Catch,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';
import type { Response } from 'express';
import { ApiError, toErrorResponse } from './api-error';

/**
 * 500 로그에 남길 내용. drizzle 쿼리 오류는 메시지에 바인딩 값(이메일 등 개인정보)이 들어가고,
 * 원인(pg 오류) 메시지도 값을 되풀이할 수 있다(22P02 등) → SQL 문장·pg 코드·호출 위치(스택 프레임)만 남긴다
 */
export function loggableError(exception: unknown): string {
  if (exception instanceof DrizzleQueryError) {
    // 스택 = 메시지(값 포함) + 호출 프레임. 메시지 바로 뒤부터만 쓴다 (값 안의 줄바꿈에 속지 않게)
    const stack = exception.stack ?? '';
    const end = stack.indexOf(exception.message);
    const frames = end < 0 ? '' : stack.slice(end + exception.message.length);
    const { code } = (exception.cause ?? {}) as { code?: unknown };
    const head = `Failed query (값 생략) [${typeof code === 'string' ? code : 'NO_CODE'}]: ${exception.query}`;
    return head + frames;
  }
  if (exception instanceof Error) return exception.stack ?? exception.message;
  // Error가 아닌 값: 문자열은 그대로, 객체는 내용(개인정보일 수 있음) 대신 종류만
  return typeof exception === 'string'
    ? exception
    : `Error가 아닌 값(${Object.prototype.toString.call(exception)})`;
}

/** 모든 실패를 docs/api.md 0장 에러 형식으로 응답한다 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const { status, body } = toErrorResponse(exception);
    if (status >= 500) this.logger.error(loggableError(exception));
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ApiError && exception.retryAfterSeconds)
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    response.status(status).json(body);
  }
}
