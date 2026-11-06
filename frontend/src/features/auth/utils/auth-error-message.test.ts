import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR, UNEXPECTED_RESPONSE } from '@/lib/api';
import { loginFailure, signupFailure } from './auth-error-message';
import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';

const invalid = (...paths: string[]) =>
  new ApiError(400, 'VALIDATION_FAILED', '', {
    fields: paths.map((path) => ({ path, reason: 'Invalid' })),
  });

describe('loginFailure', () => {
  it('로그인 정보가 틀리면 어느 칸인지 나누지 않고 알리고, 비밀번호 칸으로 포커스', () => {
    expect(loginFailure(new ApiError(401, 'INVALID_CREDENTIALS', ''))).toEqual({
      message: '이메일과 비밀번호를 다시 확인해주세요.',
      focus: 'password',
    });
  });

  it('호출 제한은 잠시 후 다시 시도 안내', () => {
    expect(
      loginFailure(
        new ApiError(429, 'RATE_LIMITED', '', { reason: 'LOGIN_THROTTLED' }),
      ),
    ).toEqual({
      message: '잠시 후 다시 로그인해주세요.',
    });
  });

  it('서버가 이메일 형식을 거절하면 이메일 칸 오류', () => {
    expect(loginFailure(invalid('email'))).toEqual({
      message: INVALID_EMAIL_MESSAGE,
      field: 'email',
    });
  });

  it('연결 실패와 그 밖의 오류', () => {
    expect(loginFailure(new ApiError(0, NETWORK_ERROR, ''))).toEqual({
      message: '잠시 후 다시 시도해주세요.',
    });
    expect(loginFailure(new ApiError(502, UNEXPECTED_RESPONSE, ''))).toEqual({
      message: '잠시 후 다시 로그인해주세요.',
    });
    expect(loginFailure(new Error('boom')).message).toBe(
      '잠시 후 다시 로그인해주세요.',
    );
  });
});

describe('signupFailure', () => {
  it('이미 가입한 이메일은 이메일 칸 오류', () => {
    expect(
      signupFailure(new ApiError(409, 'EMAIL_ALREADY_EXISTS', '')),
    ).toEqual({ message: '이미 가입한 이메일이에요.', field: 'email' });
  });

  it('호출 제한은 잠시 후 다시 시도 안내', () => {
    expect(signupFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual({
      message: '잠시 후 다시 가입해주세요.',
    });
  });

  it('검증 실패는 화면 순서상 첫 칸에 붙인다', () => {
    expect(signupFailure(invalid('password', 'email')).field).toBe('email');
    expect(signupFailure(invalid('password')).field).toBe('password');
  });

  it('칸을 알 수 없는 검증 실패·이상한 details는 일반 안내', () => {
    const fallback = {
      message: '잠시 후 다시 가입해주세요.',
    };
    expect(signupFailure(invalid('phone'))).toEqual(fallback);
    expect(signupFailure(invalid('companyName'))).toEqual(fallback);
    expect(
      signupFailure(
        new ApiError(400, 'VALIDATION_FAILED', '', { fields: 'x' }),
      ),
    ).toEqual(fallback);
    expect(
      signupFailure(
        new ApiError(400, 'VALIDATION_FAILED', '', { fields: [null, 1] }),
      ),
    ).toEqual(fallback);
  });

  it('연결 실패', () => {
    expect(signupFailure(new ApiError(0, NETWORK_ERROR, '')).message).toBe(
      '잠시 후 다시 시도해주세요.',
    );
  });
});
