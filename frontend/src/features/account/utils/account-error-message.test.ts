import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import {
  PROFILE_SAVE_FAILED_MESSAGE,
  WRONG_PASSWORD_MESSAGE,
  profileSaveFailure,
  withdrawFailure,
} from './account-error-message';
import { PHONE_FORMAT_MESSAGE } from './profile-form';

const activeItems = (reason: unknown) =>
  new ApiError(409, 'ACCOUNT_HAS_ACTIVE_ITEMS', '…', { reason });

const invalid = (path: string) =>
  new ApiError(400, 'VALIDATION_FAILED', '…', {
    fields: [{ path, reason: 'too_big' }],
  });

describe('withdrawFailure', () => {
  it('틀린 비밀번호(401 INVALID_CREDENTIALS)는 비밀번호 칸 오류', () => {
    expect(
      withdrawFailure(new ApiError(401, 'INVALID_CREDENTIALS', '…')),
    ).toEqual({ kind: 'field', message: WRONG_PASSWORD_MESSAGE });
    expect(withdrawFailure(invalid('password'))).toEqual({
      kind: 'field',
      message: WRONG_PASSWORD_MESSAGE,
    });
  });

  it('409는 details.reason마다 무엇 때문인지와 볼 곳을 알린다', () => {
    expect(withdrawFailure(activeItems('ORDER_IN_PROGRESS'))).toEqual({
      kind: 'block',
      block: {
        title: '진행 중인 주문이 있어요',
        message: '주문이 발송되거나 취소되면 탈퇴할 수 있어요.',
        link: { label: '내 주문 보기', href: '/orders' },
      },
    });
    expect(withdrawFailure(activeItems('REFUND_PENDING'))).toMatchObject({
      kind: 'block',
      block: {
        title: '환불을 기다리는 주문이 있어요',
        link: { href: '/orders' },
      },
    });
    expect(withdrawFailure(activeItems('QUOTE_IN_REVIEW'))).toMatchObject({
      kind: 'block',
      block: {
        title: '검토 중인 견적이 있어요',
        link: { href: '/quotes?status=IN_REVIEW' },
      },
    });
  });

  it('모르는 이유면 세 가지를 함께 말한다(객체의 기본 속성 이름도 모르는 이유)', () => {
    for (const reason of ['SOMETHING_NEW', 'toString', undefined]) {
      expect(withdrawFailure(activeItems(reason))).toMatchObject({
        kind: 'block',
        block: { title: '끝나지 않은 주문이나 견적이 있어요' },
      });
    }
  });

  it('로그인 실패 제한 · 연결 · 서버 오류는 버튼 위 알림', () => {
    expect(withdrawFailure(new ApiError(429, 'RATE_LIMITED', '…'))).toEqual({
      kind: 'alert',
      message: '비밀번호를 여러 번 틀렸어요. 5분 뒤에 다시 시도해주세요.',
    });
    for (const error of [
      new ApiError(0, NETWORK_ERROR, '…'),
      new ApiError(500, 'INTERNAL_ERROR', '…'),
    ]) {
      expect(withdrawFailure(error)).toEqual({
        kind: 'alert',
        message: '탈퇴하지 못했어요. 잠시 후 다시 시도해주세요.',
      });
    }
  });
});

describe('profileSaveFailure', () => {
  it('서버가 거절한 칸 아래에 보인다', () => {
    expect(profileSaveFailure(invalid('name'))).toEqual({
      message: '이름을 다시 확인해주세요.',
      field: 'name',
    });
    expect(profileSaveFailure(invalid('phone'))).toEqual({
      message: PHONE_FORMAT_MESSAGE,
      field: 'phone',
    });
  });

  it('그 밖은 저장 버튼 위 알림', () => {
    expect(profileSaveFailure(new ApiError(0, NETWORK_ERROR, '…'))).toEqual({
      message: PROFILE_SAVE_FAILED_MESSAGE,
    });
  });
});
