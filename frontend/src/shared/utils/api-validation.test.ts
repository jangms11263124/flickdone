import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { invalidFields } from './api-validation';

describe('invalidFields', () => {
  it('VALIDATION_FAILED의 틀린 칸 경로를 돌려준다', () => {
    const error = new ApiError(400, 'VALIDATION_FAILED', '', {
      fields: [
        { path: 'email', reason: 'Invalid' },
        { path: 'name', reason: 'Too long' },
      ],
    });
    expect(invalidFields(error)).toEqual(['email', 'name']);
  });

  it('칸 정보가 없거나 모양이 다르면 빈 배열', () => {
    expect(invalidFields(new ApiError(400, 'VALIDATION_FAILED', ''))).toEqual(
      [],
    );
    expect(
      invalidFields(
        new ApiError(400, 'VALIDATION_FAILED', '', {
          fields: ['email', { path: 1 }, null],
        }),
      ),
    ).toEqual([]);
  });

  it('다른 오류와 오류가 아닌 값은 빈 배열', () => {
    expect(
      invalidFields(new ApiError(409, 'EMAIL_ALREADY_EXISTS', '')),
    ).toEqual([]);
    expect(invalidFields(new Error('x'))).toEqual([]);
  });
});
