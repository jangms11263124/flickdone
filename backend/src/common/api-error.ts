import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * API 실패 응답 (docs/api.md 0장 에러 형식, 11장 코드).
 * 던지면 전역 필터가 `{ error: { code, message, details } }`로 바꾼다.
 */
export class ApiError extends Error {
  /** 있으면 응답에 `Retry-After`(초)를 붙인다 (예: 503 STORAGE_UNAVAILABLE) */
  readonly retryAfterSeconds?: number;

  constructor(
    readonly status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    /** 본문만으로 정해지는 형식 오류 → 멱등성 키에 저장해 같은 응답을 돌려줘도 됨 (docs/erd.md 7.3) */
    readonly replayable = false,
  ) {
    super(message);
  }
}

export type ErrorBody = {
  error: { code: string; message: string; details: Record<string, unknown> };
};

// Nest가 직접 던지는 예외(없는 경로, 잘못된 JSON 등)의 코드
const HTTP_CODES: Partial<Record<number, [string, string]>> = {
  400: ['VALIDATION_FAILED', '요청 형식이 올바르지 않습니다'],
  401: ['UNAUTHORIZED', '인증이 필요합니다'],
  403: ['FORBIDDEN', '권한이 없습니다'],
  404: ['NOT_FOUND', '찾을 수 없습니다'],
};

/** 어떤 예외든 응답 상태와 본문으로 바꾼다. 5xx는 내부 정보를 숨긴다 */
export function toErrorResponse(exception: unknown): {
  status: number;
  body: ErrorBody;
} {
  if (exception instanceof ApiError) {
    const { status, code, message, details } = exception;
    return { status, body: { error: { code, message, details } } };
  }
  const status =
    exception instanceof HttpException
      ? exception.getStatus()
      : clientErrorStatus(exception);
  const [code, message] =
    HTTP_CODES[status] ??
    (status < 500
      ? HTTP_CODES[400]!
      : ['INTERNAL_ERROR', '서버 오류가 발생했습니다']);
  return { status, body: { error: { code, message, details: {} } } };
}

/** express 미들웨어(body-parser)의 4xx 오류(본문 크기 초과 등)는 그 상태를 쓰고, 나머지는 500 */
function clientErrorStatus(exception: unknown): number {
  const status = (exception as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500
    ? status
    : HttpStatus.INTERNAL_SERVER_ERROR;
}
