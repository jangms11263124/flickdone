import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import type { AdminUser } from '../api/admin-users-api';
import {
  buildUpdateRequest,
  canManage,
  initialUpdateForm,
  statusChoices,
  updateFailure,
  updateNotice,
} from './user-update';

const user = (values: Partial<AdminUser>): AdminUser => ({
  publicId: 'usr_2',
  email: 'op@example.com',
  name: null,
  role: 'OPERATOR',
  status: 'ACTIVE',
  createdAt: '2026-11-01T00:00:00.000Z',
  ...values,
});
const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('관리할 수 있는 계정', () => {
  it('고객과 내 계정은 관리하지 않는다', () => {
    expect(canManage(user({}), 'usr_1')).toBe(true);
    expect(canManage(user({ role: 'ADMIN' }), 'usr_1')).toBe(true);
    expect(canManage(user({ role: 'CUSTOMER' }), 'usr_1')).toBe(false);
    expect(canManage(user({ publicId: 'usr_1' }), 'usr_1')).toBe(false);
    // 내 정보를 아직 모를 때는 내 계정을 가려내지 못하고, 서버가 막는다
    expect(canManage(user({}), undefined)).toBe(true);
  });
});

describe('변경 요청 만들기', () => {
  it('지금 값에서 바뀐 것만 보낸다', () => {
    const op = user({});
    expect(buildUpdateRequest(op, initialUpdateForm(op))).toBeNull();
    expect(
      buildUpdateRequest(op, { ...initialUpdateForm(op), role: 'ADMIN' }),
    ).toEqual({ role: 'ADMIN' });
    expect(
      buildUpdateRequest(op, { role: 'ADMIN', status: 'DISABLED' }),
    ).toEqual({ role: 'ADMIN', status: 'DISABLED' });
  });

  it('초대 대기 계정은 비활성으로만 바꿀 수 있다', () => {
    const invited = user({ status: 'INVITED' });
    expect(statusChoices(invited)).toEqual(['INVITED', 'DISABLED']);
    expect(statusChoices(user({ status: 'DISABLED' }))).toEqual([
      'ACTIVE',
      'DISABLED',
    ]);
    expect(buildUpdateRequest(invited, initialUpdateForm(invited))).toBeNull();
    expect(
      buildUpdateRequest(invited, { role: 'OPERATOR', status: 'DISABLED' }),
    ).toEqual({ status: 'DISABLED' });
  });
});

describe('변경 결과 알림', () => {
  it('역할·비활성화·재활성화를 알리고, 로그인이 풀린다는 것도 알린다', () => {
    const before = user({});
    expect(
      updateNotice(before, user({ role: 'ADMIN' }), { role: 'ADMIN' }),
    ).toBe(
      'op@example.com의 역할을 관리자(으)로 바꿨어요. 이 계정은 다시 로그인해야 해요.',
    );
    expect(
      updateNotice(before, user({ status: 'DISABLED' }), {
        status: 'DISABLED',
      }),
    ).toContain('비활성화했어요');
    expect(
      updateNotice(user({ status: 'DISABLED' }), user({ status: 'ACTIVE' }), {
        status: 'ACTIVE',
      }),
    ).toContain('다시 활성화했어요');
  });

  it('비밀번호가 없던 초대 계정을 다시 활성화하면 초대 대기로 돌아왔다고 알린다', () => {
    const notice = updateNotice(
      user({ status: 'DISABLED' }),
      user({ status: 'INVITED' }),
      { status: 'ACTIVE' },
    );
    expect(notice).toContain('초대 대기로 되돌렸어요');
    expect(notice).toContain('초대 메일을 다시 보내야');
    // 로그인할 수 없는 계정이라 다시 로그인하라는 말은 붙이지 않는다
    expect(notice).not.toContain('로그인');
  });

  it('수락 전 계정은 로그인한 적이 없어 로그아웃 안내를 붙이지 않는다', () => {
    const invited = user({ status: 'INVITED' });
    expect(
      updateNotice(invited, { ...invited, role: 'ADMIN' }, { role: 'ADMIN' }),
    ).not.toContain('로그인');
  });
});

describe('변경 실패 문구', () => {
  it('자기 자신·마지막 관리자는 바꿀 수 없다고 알리고 대화상자는 그대로 둔다', () => {
    const failure = updateFailure(
      apiError(409, 'LAST_ADMIN'),
      'op@example.com',
    );
    expect(failure.message).toContain('마지막 활성 관리자');
    expect(failure.outdated).toBeUndefined();
  });

  it('고객↔직원 변경, 초대 수락 전 활성화, 없는 계정은 화면이 낡은 것이라 목록을 다시 불러오게 한다', () => {
    for (const [status, code] of [
      [409, 'ROLE_CHANGE_NOT_ALLOWED'],
      [409, 'INVALID_STATUS_TRANSITION'],
      [404, 'NOT_FOUND'],
    ] as const) {
      expect(
        updateFailure(apiError(status, code), 'op@example.com').outdated,
      ).toBe(true);
    }
    expect(
      updateFailure(
        apiError(409, 'INVALID_STATUS_TRANSITION'),
        'op@example.com',
      ).message,
    ).toContain('op@example.com');
  });

  it('권한·만료·네트워크·그 밖의 실패', () => {
    expect(
      updateFailure(apiError(403, 'FORBIDDEN'), 'a@b.co').message,
    ).toContain('관리자만');
    expect(
      updateFailure(apiError(401, 'UNAUTHORIZED'), 'a@b.co').message,
    ).toContain('만료');
    const network = updateFailure(apiError(0, NETWORK_ERROR), 'a@b.co');
    expect(network.uncertain).toBe(true);
    expect(network.message).toContain('확인하지 못했어요');
    expect(updateFailure(apiError(500, 'INTERNAL'), 'a@b.co')).toEqual({
      message: '변경하지 못했어요. 잠시 후 다시 시도해주세요.',
    });
  });
});
