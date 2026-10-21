/**
 * API 실패 응답 `{ error: { code, message, details } }` (docs/api.md 0장 에러 형식, 11장 에러 코드).
 * 서버에 닿지 못했거나 본문이 에러 형식이 아니면 아래 두 코드로 만든다.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** fetch 자체가 실패함 (서버 꺼짐·네트워크 끊김) */
export const NETWORK_ERROR = 'NETWORK_ERROR';
/** 실패 응답인데 본문이 에러 형식이 아님 (프록시 오류 페이지 등) */
export const UNEXPECTED_RESPONSE = 'UNEXPECTED_RESPONSE';

export function isApiError(error: unknown, code?: string): error is ApiError {
  return (
    error instanceof ApiError && (code === undefined || error.code === code)
  );
}
