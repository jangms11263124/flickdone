import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';
import {
  buildInviteRequest,
  EMPTY_INVITE_FORM,
  inviteFailure,
  reinviteFailure,
  validateInvite,
} from './invite-form';

const form = (values: Partial<typeof EMPTY_INVITE_FORM>) => ({
  ...EMPTY_INVITE_FORM,
  ...values,
});
const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('초대 입력 검사', () => {
  it('이메일이 비었거나 형식이 틀리거나 너무 길면 알려 준다', () => {
    expect(validateInvite(form({ email: '  ' })).email).toBe(
      '이메일을 입력해주세요.',
    );
    expect(validateInvite(form({ email: 'op@example' })).email).toBe(
      INVALID_EMAIL_MESSAGE,
    );
    expect(
      validateInvite(form({ email: `${'a'.repeat(251)}@b.co` })).email,
    ).toContain('255자');
    expect(validateInvite(form({ email: ' op@example.com ' }))).toEqual({});
  });

  it('이름은 100자까지, 비워 두어도 된다', () => {
    expect(validateInvite(form({ email: 'a@b.co', name: '' }))).toEqual({});
    expect(
      validateInvite(form({ email: 'a@b.co', name: '가'.repeat(101) })).name,
    ).toContain('100자');
  });
});

describe('초대 요청 만들기', () => {
  it('공백을 지우고 비운 이름은 보내지 않는다', () => {
    expect(
      buildInviteRequest(form({ email: ' op@example.com ', name: '  ' })),
    ).toEqual({ email: 'op@example.com', role: 'OPERATOR' });
    expect(
      buildInviteRequest(
        form({ email: 'ad@example.com', name: ' 김관리 ', role: 'ADMIN' }),
      ),
    ).toEqual({ email: 'ad@example.com', name: '김관리', role: 'ADMIN' });
  });
});

describe('초대 실패 문구', () => {
  it('이메일 중복은 이메일 칸의 오류로 보인다', () => {
    const failure = inviteFailure(apiError(409, 'EMAIL_ALREADY_EXISTS'));
    expect(failure.field).toBe('email');
    expect(failure.message).toContain('이미');
  });

  it('서버가 거절한 칸이 있으면 그 칸의 오류로 보인다', () => {
    const invalid = (...paths: string[]) =>
      new ApiError(400, 'VALIDATION_FAILED', '', {
        fields: paths.map((path) => ({ path, reason: 'Invalid' })),
      });
    expect(inviteFailure(invalid('email'))).toEqual({
      field: 'email',
      message: INVALID_EMAIL_MESSAGE,
    });
    expect(inviteFailure(invalid('name')).field).toBe('name');
    // 이메일과 이름이 함께 틀리면 위에 있는 이메일부터
    expect(inviteFailure(invalid('name', 'email')).field).toBe('email');
    // 칸을 알 수 없으면 대화상자 위쪽 알림
    const unknown = inviteFailure(invalid('role'));
    expect(unknown.field).toBeUndefined();
    expect(unknown.message).toContain('확인');
  });

  it('권한·검증 오류는 이유를 알리고, 네트워크 오류는 결과를 모른다고 알린다', () => {
    expect(inviteFailure(apiError(403, 'FORBIDDEN')).message).toContain(
      '관리자만',
    );
    expect(inviteFailure(apiError(400, 'VALIDATION_FAILED')).message).toContain(
      '확인',
    );
    const network = inviteFailure(apiError(0, NETWORK_ERROR));
    expect(network.uncertain).toBe(true);
    expect(network.message).toContain('확인하지 못했어요');
    expect(inviteFailure(apiError(500, 'INTERNAL')).uncertain).toBeUndefined();
  });
});

describe('재발송 실패 문구', () => {
  it('상태가 달라졌거나 계정이 없으면 목록을 다시 불러오게 한다', () => {
    for (const code of ['INVALID_STATUS_TRANSITION', 'NOT_FOUND']) {
      const failure = reinviteFailure(apiError(409, code), 'op@example.com');
      expect(failure.outdated).toBe(true);
      expect(failure.message).toContain('op@example.com');
    }
  });

  it('그 밖의 실패는 다시 시도하게 하고 목록은 두고 본다', () => {
    const failure = reinviteFailure(
      apiError(500, 'INTERNAL'),
      'op@example.com',
    );
    expect(failure.outdated).toBe(false);
    expect(failure.message).toContain('다시 보내지 못했어요');
    expect(
      reinviteFailure(apiError(403, 'FORBIDDEN'), 'op@example.com').message,
    ).toContain('관리자만');
  });
});
