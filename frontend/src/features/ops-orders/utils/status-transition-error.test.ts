import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import {
  remakeChangeFailure,
  statusChangeFailure,
} from './status-transition-error';

const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('상태 바꾸기 실패 문구', () => {
  it('결제 전 제작 대기(409) · 허용되지 않는 전이(409) · 주문 없음(404)은 대화상자를 닫고 최신 내용을 받게 한다', () => {
    expect(statusChangeFailure(apiError(409, 'PAYMENT_REQUIRED'))).toEqual({
      message:
        '결제가 확인되지 않은 주문이라 제작 대기로 바꿀 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    expect(
      statusChangeFailure(apiError(409, 'INVALID_STATUS_TRANSITION')),
    ).toEqual({
      message:
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    // 이 화면은 toStatus만 보내므로 400은 입력 오류가 아니라 상태가 바뀐 경우다
    // (화면은 REVIEWING인데 실제 PRINTING·COMPLETED면 서버가 QUEUED를 사유 없는 재제작 되돌림으로 본다)
    expect(statusChangeFailure(apiError(400, 'VALIDATION_FAILED'))).toEqual({
      message:
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    expect(statusChangeFailure(apiError(404, 'NOT_FOUND'))).toMatchObject({
      outdated: true,
      closeDialog: true,
    });
  });

  it('재제작 추가 청구 미납(409 PAYMENT_REQUIRED, details.reason REMAKE_CHARGE)은 출력 문구로 안내한다', () => {
    expect(
      statusChangeFailure(
        new ApiError(409, 'PAYMENT_REQUIRED', 'x', { reason: 'REMAKE_CHARGE' }),
      ),
    ).toEqual({
      message:
        '재제작 추가 청구의 입금이 확인되지 않아 출력할 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
  });

  it('연결 실패는 대화상자를 두고 처리 여부를 보려고 다시 받게 한다', () => {
    expect(
      statusChangeFailure(new ApiError(0, NETWORK_ERROR, 'x')),
    ).toMatchObject({ outdated: true, closeDialog: false });
  });

  it.each([
    [
      403,
      'FORBIDDEN',
      '상태를 바꿀 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    ],
    [401, 'UNAUTHORIZED', '로그인이 만료됐어요. 다시 로그인해주세요.'],
    [401, 'LOGIN_REQUIRED', '로그인이 만료됐어요. 다시 로그인해주세요.'],
    [429, 'RATE_LIMITED', '요청이 많아요. 잠시 후 다시 시도해주세요.'],
    [
      409,
      'IDEMPOTENCY_KEY_IN_PROGRESS',
      '같은 요청을 처리하고 있어요. 잠시 후 다시 눌러주세요.',
    ],
    [
      409,
      'IDEMPOTENCY_KEY_REUSED',
      '요청을 새로 만들었어요. 한 번 더 눌러주세요.',
    ],
    [
      500,
      'INTERNAL_ERROR',
      '상태를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.',
    ],
  ])('%i %s는 대화상자 안에서 안내한다', (status, code, message) => {
    expect(statusChangeFailure(apiError(status, code))).toEqual({
      message,
      outdated: false,
      closeDialog: false,
    });
  });

  it('API 오류가 아니면 일반 문구', () => {
    expect(statusChangeFailure(new Error('x')).message).toBe(
      '상태를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.',
    );
  });
});

describe('재제작 되돌림 실패 문구', () => {
  const validation = (path: unknown) =>
    new ApiError(400, 'VALIDATION_FAILED', 'x', {
      fields: [{ path, reason: '서버 문구' }],
    });

  it.each([
    ['reason', '되돌림 사유를 입력해주세요.', false],
    ['fault', '귀책을 선택해주세요.', false],
    ['remakeChargeKrw', '추가 청구액을 다시 확인해주세요.', false],
    ['itemNos', '이 주문의 품목이 아니에요. 최신 내용을 불러왔어요.', true],
  ] as const)(
    '400 %s는 그 칸에 알리고 대화상자를 닫지 않는다',
    (path, message, outdated) => {
      expect(remakeChangeFailure(validation(path))).toEqual({
        message,
        field: path,
        outdated,
        closeDialog: false,
      });
    },
  );

  it('칸을 알 수 없는 400은 상태가 바뀐 것이 아니라 입력 확인 문구로 알린다', () => {
    for (const error of [
      apiError(400, 'VALIDATION_FAILED'),
      validation('unknown'),
      validation(undefined),
    ]) {
      expect(remakeChangeFailure(error)).toEqual({
        message: '입력한 내용을 다시 확인해주세요.',
        outdated: false,
        closeDialog: false,
      });
    }
  });

  it('같은 400이라도 상태 바꾸기는 상태가 바뀐 것으로 닫는다(되돌림만 입력 오류로 본다)', () => {
    expect(statusChangeFailure(validation('reason')).closeDialog).toBe(true);
  });

  it('그 밖의 오류는 상태 바꾸기와 같다', () => {
    for (const error of [
      apiError(409, 'INVALID_STATUS_TRANSITION'),
      apiError(404, 'NOT_FOUND'),
      apiError(403, 'FORBIDDEN'),
      apiError(0, NETWORK_ERROR),
      new Error('x'),
    ]) {
      expect(remakeChangeFailure(error)).toEqual(statusChangeFailure(error));
    }
  });
});
