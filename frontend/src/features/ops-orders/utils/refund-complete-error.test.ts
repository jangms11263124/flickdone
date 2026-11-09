import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api/api-error';
import { refundCompleteFailure } from './refund-complete-error';

const apiError = (status: number, code: string) =>
  new ApiError(status, code, code);

describe('환불 완료 기록 실패 문구', () => {
  it('환불액이 다르면(400) 환불액 칸에 붙이고 대화상자는 그대로 둔다', () => {
    expect(
      refundCompleteFailure(apiError(400, 'PAYMENT_AMOUNT_MISMATCH')),
    ).toEqual({
      message:
        '환불액이 이 주문의 결제 금액(부가세 포함)과 달라요. 전액 환불한 내역을 다시 확인해주세요.',
      field: 'amount',
      outdated: false,
      closeDialog: false,
    });
  });

  it('환불 대기가 아니면(409) 대화상자를 닫고 최신 내용을 받게 한다', () => {
    const failure = refundCompleteFailure(apiError(409, 'REFUND_NOT_PENDING'));
    expect(failure).toMatchObject({
      outdated: true,
      closeDialog: true,
    });
    expect(failure.field).toBeUndefined();
  });

  it('주문이 없으면(404) 닫고 다시 받게 한다', () => {
    expect(refundCompleteFailure(apiError(404, 'NOT_FOUND'))).toMatchObject({
      outdated: true,
      closeDialog: true,
    });
  });

  it('연결 실패는 열어 둔 채 처리 여부를 보려고 다시 받게 한다', () => {
    expect(refundCompleteFailure(apiError(0, NETWORK_ERROR))).toMatchObject({
      outdated: true,
      closeDialog: false,
    });
  });

  it('서버 메시지를 보이지 않고 알 수 없는 오류는 일반 문구로 바꾼다', () => {
    const generic = '환불 완료를 기록하지 못했어요. 잠시 후 다시 시도해주세요.';
    expect(refundCompleteFailure(apiError(500, 'INTERNAL_ERROR')).message).toBe(
      generic,
    );
    expect(refundCompleteFailure(new Error('boom')).message).toBe(generic);
  });

  it('권한 · 요청 제한 · 키 충돌 · 입력 오류는 대화상자 안 문구만 바꾼다', () => {
    for (const [status, code] of [
      [403, 'FORBIDDEN'],
      [429, 'RATE_LIMITED'],
      [409, 'IDEMPOTENCY_KEY_IN_PROGRESS'],
      [409, 'IDEMPOTENCY_KEY_REUSED'],
      [400, 'VALIDATION_FAILED'],
    ] as const) {
      expect(refundCompleteFailure(apiError(status, code))).toMatchObject({
        outdated: false,
        closeDialog: false,
      });
    }
  });
});
