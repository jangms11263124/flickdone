import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR, UNEXPECTED_RESPONSE } from '@/lib/api';
import { loginFailure, signupFailure } from './auth-error-message';
import {
  COMPANY_NAME_LENGTH_MESSAGE,
  INVALID_EMAIL_MESSAGE,
} from './auth-validation';

const invalid = (...paths: string[]) =>
  new ApiError(400, 'VALIDATION_FAILED', '', {
    fields: paths.map((path) => ({ path, reason: 'Invalid' })),
  });

describe('loginFailure', () => {
  it('로그인 정보가 틀리면 어느 칸인지 나누지 않고 알리고, 비밀번호 칸으로 포커스', () => {
    expect(loginFailure(new ApiError(401, 'INVALID_CREDENTIALS', ''))).toEqual({
      message: '이메일 또는 비밀번호가 맞지 않아요. 다시 확인해 주세요.',
      focus: 'password',
    });
  });

  it('호출 제한은 잠시 후 다시 시도 안내', () => {
    expect(
      loginFailure(
        new ApiError(429, 'RATE_LIMITED', '', { reason: 'LOGIN_THROTTLED' }),
      ),
    ).toEqual({
      message: '로그인 시도가 많아 잠시 멈췄어요. 잠시 후 다시 시도해 주세요.',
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
      message: '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해 주세요.',
    });
    expect(loginFailure(new ApiError(502, UNEXPECTED_RESPONSE, ''))).toEqual({
      message: '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.',
    });
    expect(loginFailure(new Error('boom')).message).toBe(
      '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.',
    );
  });
});

describe('signupFailure', () => {
  it('이미 가입된 이메일은 이메일 칸 오류 (화면에서 로그인 링크를 붙인다)', () => {
    expect(
      signupFailure(new ApiError(409, 'EMAIL_ALREADY_EXISTS', '')),
    ).toEqual({
      message: '이미 가입된 이메일이에요.',
      field: 'email',
      emailTaken: true,
    });
  });

  it('호출 제한은 잠시 후 다시 시도 안내', () => {
    expect(signupFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual({
      message: '가입 요청이 많아 잠시 멈췄어요. 잠시 후 다시 시도해 주세요.',
    });
  });

  it('검증 실패는 화면 순서상 첫 칸에 붙인다', () => {
    expect(signupFailure(invalid('password', 'email')).field).toBe('email');
    expect(signupFailure(invalid('password')).field).toBe('password');
    expect(signupFailure(invalid('companyName'))).toEqual({
      message: COMPANY_NAME_LENGTH_MESSAGE,
      field: 'companyName',
    });
  });

  it('칸을 알 수 없는 검증 실패·이상한 details는 일반 안내', () => {
    const fallback = {
      message: '가입하지 못했어요. 잠시 후 다시 시도해 주세요.',
    };
    expect(signupFailure(invalid('phone'))).toEqual(fallback);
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
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해 주세요.',
    );
  });
});
