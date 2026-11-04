import { describe, expect, it } from 'vitest';
import {
  ApiError,
  NETWORK_ERROR,
  UNEXPECTED_RESPONSE,
} from '@/lib/api/api-error';
import { reviewErrorKind } from './review-error';

describe('reviewErrorKind', () => {
  it.each([
    [401, 'LOGIN_REQUIRED', 'unauthorized'],
    [401, 'UNAUTHORIZED', 'unauthorized'],
    [403, 'FORBIDDEN', 'forbidden'],
    [404, 'NOT_FOUND', 'notFound'],
    [400, 'VALIDATION_FAILED', 'failed'],
    [500, 'INTERNAL_ERROR', 'failed'],
    [0, NETWORK_ERROR, 'failed'],
    [502, UNEXPECTED_RESPONSE, 'failed'],
  ] as const)('%i %s는 %s로 구분한다', (status, code, kind) => {
    expect(reviewErrorKind(new ApiError(status, code, '실패'))).toBe(kind);
  });

  it('ApiError가 아닌 오류는 다시 시도할 수 있는 실패로 본다', () => {
    expect(reviewErrorKind(new Error('offline'))).toBe('failed');
    expect(reviewErrorKind('404')).toBe('failed');
    expect(reviewErrorKind(null)).toBe('failed');
  });
});
