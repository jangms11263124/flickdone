import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR, UNEXPECTED_RESPONSE } from '@/lib/api';
import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';
import {
  ACCEPT_RATE_LIMITED_MESSAGE,
  INVITE_LINK_INVALID,
  acceptInviteFailure,
  RESET_LINK_INVALID,
  RESET_RATE_LIMITED_MESSAGE,
  loginFailure,
  resetMailFailure,
  resetPasswordFailure,
  signupFailure,
} from './auth-error-message';
import { PASSWORD_LENGTH_MESSAGE } from './auth-validation';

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

  it('호출 제한은 서버 오류와 달리 기다릴 시간(최대 5분)을 붙인다', () => {
    expect(
      loginFailure(
        new ApiError(429, 'RATE_LIMITED', '', { reason: 'LOGIN_THROTTLED' }),
      ),
    ).toEqual({
      message: '잠시 후 다시 로그인해주세요. 최대 5분이 걸려요.',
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

  it('호출 제한은 서버 오류와 달리 기다릴 시간(최대 1시간)을 붙인다', () => {
    expect(signupFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual({
      message: '잠시 후 다시 가입해주세요. 최대 1시간이 걸려요.',
    });
  });

  it('검증 실패는 화면 순서상 첫 칸에 붙인다', () => {
    expect(signupFailure(invalid('password', 'email')).field).toBe('email');
    expect(signupFailure(invalid('password')).field).toBe('password');
    expect(signupFailure(invalid('agreements', 'password')).field).toBe(
      'password',
    );
  });

  it('약관 미동의는 FE · BE가 어긋난 경우라 칸 없이 일반 실패 (S15P31D110-206)', () => {
    const fallback = { message: '잠시 후 다시 가입해주세요.' };
    expect(signupFailure(invalid('agreements'))).toEqual(fallback);
    expect(signupFailure(invalid('agreements.privacyPolicy'))).toEqual(
      fallback,
    );
    expect(signupFailure(invalid('agreements.termsOfService'))).toEqual(
      fallback,
    );
  });

  it('이름 · 연락처 거절은 그 칸 오류로 (2차 QA 24)', () => {
    expect(signupFailure(invalid('name'))).toEqual({
      message: '이름을 다시 확인해주세요.',
      field: 'name',
    });
    expect(signupFailure(invalid('phone'))).toEqual({
      message: '연락처를 정확히 입력해주세요. 예: 010-1234-5678',
      field: 'phone',
    });
  });

  it('칸을 알 수 없는 검증 실패·이상한 details는 일반 안내', () => {
    const fallback = {
      message: '잠시 후 다시 가입해주세요.',
    };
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

describe('resetMailFailure', () => {
  it('호출 제한은 최대 1시간 뒤 다시 시도 안내', () => {
    expect(resetMailFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual({
      message: RESET_RATE_LIMITED_MESSAGE,
    });
  });

  it('서버가 이메일을 거절하면(탈퇴 계정용 주소 등) 이메일 칸 오류', () => {
    expect(resetMailFailure(invalid('email'))).toEqual({
      message: INVALID_EMAIL_MESSAGE,
      field: 'email',
    });
  });

  it('연결 실패 · 그 밖의 오류는 잠시 후 다시 시도', () => {
    const fallback = { message: '잠시 후 다시 시도해주세요.' };
    expect(resetMailFailure(new ApiError(0, NETWORK_ERROR, ''))).toEqual(
      fallback,
    );
    expect(
      resetMailFailure(new ApiError(502, UNEXPECTED_RESPONSE, '')),
    ).toEqual(fallback);
    expect(resetMailFailure(new ApiError(403, 'FORBIDDEN', ''))).toEqual(
      fallback,
    );
  });
});

describe('resetPasswordFailure', () => {
  it('무효 · 만료 · 사용된 링크와 형식이 틀린 token은 링크를 쓸 수 없음', () => {
    expect(resetPasswordFailure(new ApiError(400, 'TOKEN_INVALID', ''))).toBe(
      RESET_LINK_INVALID,
    );
    expect(resetPasswordFailure(invalid('token'))).toBe(RESET_LINK_INVALID);
  });

  it('유효한 링크라도 호출 제한이면 최대 1시간 뒤 다시 시도 안내', () => {
    expect(resetPasswordFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual(
      { message: RESET_RATE_LIMITED_MESSAGE },
    );
  });

  it('서버가 비밀번호 길이를 거절하면 비밀번호 칸 오류', () => {
    expect(resetPasswordFailure(invalid('password'))).toEqual({
      message: PASSWORD_LENGTH_MESSAGE,
      field: 'password',
    });
  });

  it('연결 실패 · 그 밖의 오류는 잠시 후 다시 시도', () => {
    expect(resetPasswordFailure(new ApiError(0, NETWORK_ERROR, ''))).toEqual({
      message: '잠시 후 다시 시도해주세요.',
    });
    expect(resetPasswordFailure(invalid(''))).toEqual({
      message: '잠시 후 다시 시도해주세요.',
    });
  });
});

describe('acceptInviteFailure', () => {
  it('무효 · 만료 · 사용된 링크와 형식이 틀린 token은 링크를 쓸 수 없음', () => {
    expect(acceptInviteFailure(new ApiError(400, 'TOKEN_INVALID', ''))).toBe(
      INVITE_LINK_INVALID,
    );
    expect(acceptInviteFailure(invalid('token'))).toBe(INVITE_LINK_INVALID);
  });

  it('유효한 링크라도 호출 제한이면 최대 1시간 뒤 다시 시도 안내', () => {
    expect(acceptInviteFailure(new ApiError(429, 'RATE_LIMITED', ''))).toEqual({
      message: ACCEPT_RATE_LIMITED_MESSAGE,
    });
  });

  it('서버가 비밀번호 길이를 거절하면 비밀번호 칸 오류', () => {
    expect(acceptInviteFailure(invalid('password'))).toEqual({
      message: PASSWORD_LENGTH_MESSAGE,
      field: 'password',
    });
  });

  it('연결 실패 · 그 밖의 오류는 잠시 후 다시 시도', () => {
    expect(acceptInviteFailure(new ApiError(0, NETWORK_ERROR, ''))).toEqual({
      message: '잠시 후 다시 시도해주세요.',
    });
    expect(acceptInviteFailure(invalid(''))).toEqual({
      message: '잠시 후 다시 시도해주세요.',
    });
  });
});
