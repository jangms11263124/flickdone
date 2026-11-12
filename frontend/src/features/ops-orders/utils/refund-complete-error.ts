import { NETWORK_ERROR, isApiError } from '@/lib/api/api-error';

export type RefundCompleteFailure = {
  message: string;
  /** 환불액 칸에 붙일 오류(서버가 결제 금액과 다르다고 했다). 있으면 대화상자 아래 일반 오류에는 보이지 않는다 */
  field?: 'amount';
  /**
   * 화면이 서버와 달랐거나 달라졌을 수 있다. 주문 · 결제를 다시 받아야 한다
   * (이미 기록됨 · 주문 없음, 또는 처리됐는지 모르는 연결 실패)
   */
  outdated: boolean;
  /** 다시 눌러도 같은 결과라서 대화상자를 닫고 이유를 카드에 보인다 */
  closeDialog: boolean;
};

const GENERIC = '환불 완료를 기록하지 못했어요. 잠시 후 다시 시도해주세요.';

/**
 * 환불 완료 기록(POST /orders/{orderNo}/payments/refund-complete) 실패를 운영자 문구로 바꾼다 (docs/api.md 8장 에러, 11장).
 * 금액이 다르다(400) · 환불 대기가 아니다(409)가 업무 오류다. 서버가 실제 결제액을 확인하지 못하면 500이라 일반 문구로 둔다.
 */
export function refundCompleteFailure(error: unknown): RefundCompleteFailure {
  const failure = (
    message: string,
    flags: Partial<Omit<RefundCompleteFailure, 'message'>> = {},
  ): RefundCompleteFailure => ({
    message,
    outdated: false,
    closeDialog: false,
    ...flags,
  });
  if (!isApiError(error)) return failure(GENERIC);
  switch (error.code) {
    case 'PAYMENT_AMOUNT_MISMATCH':
      return failure(
        '환불액이 이 주문의 결제 금액(부가세 포함)과 달라요. 전액 환불한 내역을 다시 확인해주세요.',
        { field: 'amount' },
      );
    case 'REFUND_NOT_PENDING':
      return failure(
        '환불 대기 상태가 아니에요. 이미 환불 완료로 기록됐을 수 있어요. 최신 내용을 불러왔어요.',
        { outdated: true, closeDialog: true },
      );
    case 'IDEMPOTENCY_KEY_IN_PROGRESS':
      return failure('같은 요청을 처리하고 있어요. 잠시 후 다시 눌러주세요.');
    case 'IDEMPOTENCY_KEY_REUSED':
      return failure('요청을 새로 만들었어요. 한 번 더 눌러주세요.');
    case 'VALIDATION_FAILED':
      return failure('입력한 내용을 다시 확인해주세요.');
    case 'NOT_FOUND':
      return failure('주문을 찾을 수 없어요. 목록에서 다시 확인해주세요.', {
        outdated: true,
        closeDialog: true,
      });
    case 'FORBIDDEN':
      return failure(
        '환불 완료를 기록할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
      );
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return failure('로그인이 만료됐어요. 다시 로그인해주세요.');
    case 'RATE_LIMITED':
      return failure('요청이 많아요. 잠시 후 다시 시도해주세요.');
    case NETWORK_ERROR:
      // 요청이 서버에 닿았는지 모른다. 화면을 다시 받아 처리 여부를 보고, 같은 입력으로 다시 누르면 중복 없이 처리된다
      return failure(
        '서버에 연결할 수 없어요. 처리됐는지 확인하려고 화면을 다시 불러올게요. 연결을 확인하고 다시 눌러주세요.',
        { outdated: true },
      );
    default:
      return failure(GENERIC);
  }
}
