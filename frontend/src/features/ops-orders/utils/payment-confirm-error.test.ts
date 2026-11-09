import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import { paymentConfirmFailure } from './payment-confirm-error';

const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('입금 확인 실패 문구', () => {
  it('금액이 다르면(400) 입금액 칸에 붙이고 대화상자는 그대로 둔다', () => {
    expect(
      paymentConfirmFailure(apiError(400, 'PAYMENT_AMOUNT_MISMATCH')),
    ).toEqual({
      message:
        '입금액이 이 주문의 청구 금액(부가세 포함)과 달라요. 입금 내역을 다시 확인해주세요.',
      field: 'amount',
      outdated: false,
      closeDialog: false,
    });
  });

  it('이미 확인된 주문 · 취소/반려된 주문(409)은 대화상자를 닫고 최신 내용을 받게 한다', () => {
    const confirmed = paymentConfirmFailure(
      apiError(409, 'PAYMENT_ALREADY_CONFIRMED'),
    );
    expect(confirmed).toMatchObject({
      message: '이미 입금이 확인된 주문이에요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    const ended = paymentConfirmFailure(
      apiError(409, 'INVALID_STATUS_TRANSITION'),
    );
    expect(ended).toMatchObject({
      message:
        '취소되거나 반려된 주문이라 입금을 확인할 수 없어요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    expect(confirmed.field).toBeUndefined();
  });

  it('재제작 추가 청구(REMAKE)는 같은 코드라도 미납 추가 청구 문구로 알린다', () => {
    expect(
      paymentConfirmFailure(apiError(400, 'PAYMENT_AMOUNT_MISMATCH'), 'REMAKE'),
    ).toEqual({
      message:
        '입금액이 미납 추가 청구(부가세 포함)와 달라요. 입금 내역을 다시 확인해주세요.',
      field: 'amount',
      outdated: false,
      closeDialog: false,
    });
    expect(
      paymentConfirmFailure(
        apiError(409, 'PAYMENT_ALREADY_CONFIRMED'),
        'REMAKE',
      ),
    ).toMatchObject({
      message:
        '미납 추가 청구가 없어요. 이미 입금이 확인됐을 수 있어요. 최신 내용을 불러왔어요.',
      outdated: true,
      closeDialog: true,
    });
    // 취소/반려 · 권한 같은 나머지는 목적과 상관없이 같다
    expect(
      paymentConfirmFailure(
        apiError(409, 'INVALID_STATUS_TRANSITION'),
        'REMAKE',
      ).message,
    ).toBe(
      paymentConfirmFailure(apiError(409, 'INVALID_STATUS_TRANSITION')).message,
    );
  });

  it('연결 실패는 처리됐는지 모르니 최신 내용을 받게 하지만 대화상자는 열어 둔다', () => {
    expect(paymentConfirmFailure(apiError(0, NETWORK_ERROR))).toMatchObject({
      outdated: true,
      closeDialog: false,
    });
  });

  it('주문이 없으면(404) 닫고 최신 내용을 받게 한다', () => {
    expect(paymentConfirmFailure(apiError(404, 'NOT_FOUND'))).toMatchObject({
      outdated: true,
      closeDialog: true,
    });
  });

  it.each([
    ['VALIDATION_FAILED', 400, '입력한 내용을 다시 확인해주세요.'],
    [
      'IDEMPOTENCY_KEY_IN_PROGRESS',
      409,
      '같은 요청을 처리하고 있어요. 잠시 후 다시 눌러주세요.',
    ],
    [
      'IDEMPOTENCY_KEY_REUSED',
      409,
      '요청을 새로 만들었어요. 한 번 더 눌러주세요.',
    ],
    [
      'FORBIDDEN',
      403,
      '입금을 확인할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    ],
    ['UNAUTHORIZED', 401, '로그인이 만료됐어요. 다시 로그인해주세요.'],
    ['LOGIN_REQUIRED', 401, '로그인이 만료됐어요. 다시 로그인해주세요.'],
    ['RATE_LIMITED', 429, '요청이 많아요. 잠시 후 다시 시도해주세요.'],
  ])('%s(%i)는 대화상자 안 문구로 알린다', (code, status, message) => {
    expect(paymentConfirmFailure(apiError(status, code))).toEqual({
      message,
      outdated: false,
      closeDialog: false,
    });
  });

  it('모르는 오류 · 서버 오류 · API 오류가 아닌 예외는 일반 문구', () => {
    const generic = '입금을 확인하지 못했어요. 잠시 후 다시 시도해주세요.';
    expect(paymentConfirmFailure(apiError(500, 'INTERNAL_ERROR')).message).toBe(
      generic,
    );
    expect(paymentConfirmFailure(new Error('boom')).message).toBe(generic);
    expect(paymentConfirmFailure(null).message).toBe(generic);
  });
});
