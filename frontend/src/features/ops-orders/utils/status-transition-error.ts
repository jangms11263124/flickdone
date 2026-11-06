import { NETWORK_ERROR, isApiError } from '@/lib/api/api-error';

export type StatusChangeFailure = {
  message: string;
  /**
   * 화면이 서버와 달랐거나 달라졌을 수 있다. 주문 · 결제 · 이력을 다시 받아야 한다
   * (다른 운영자가 먼저 처리함 · 결제 미확인 · 주문 없음, 또는 처리됐는지 모르는 연결 실패)
   */
  outdated: boolean;
  /** 다시 눌러도 같은 결과라서 대화상자를 닫고 이유를 카드에 보인다 */
  closeDialog: boolean;
};

const GENERIC = '상태를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.';

/**
 * 상태 바꾸기(POST /orders/{orderNo}/status-events) 실패를 운영자 문구로 바꾼다 (docs/api.md 7장 처리 순서 5번, 11장).
 * 결제 전 제작 대기 전환 · 재제작 청구 미납 출력(409 PAYMENT_REQUIRED)과 허용되지 않는 전이 · 단계 건너뛰기 · 끝난 주문(409 INVALID_STATUS_TRANSITION)이 업무 오류다.
 */
export function statusChangeFailure(error: unknown): StatusChangeFailure {
  const failure = (
    message: string,
    flags: Partial<Omit<StatusChangeFailure, 'message'>> = {},
  ): StatusChangeFailure => ({
    message,
    outdated: false,
    closeDialog: false,
    ...flags,
  });
  if (!isApiError(error)) return failure(GENERIC);
  switch (error.code) {
    case 'PAYMENT_REQUIRED':
      // 같은 코드가 두 경우에 온다: 주문 대금 미확인(제작 대기 전환), 재제작 추가 청구 미납(출력 시작, details.reason)
      return failure(
        error.details.reason === 'REMAKE_CHARGE'
          ? '재제작 추가 청구의 입금이 확인되지 않아 출력할 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.'
          : '결제가 확인되지 않은 주문이라 제작 대기로 바꿀 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.',
        { outdated: true, closeDialog: true },
      );
    case 'INVALID_STATUS_TRANSITION':
    // 이 화면은 toStatus만 보낸다. 화면은 REVIEWING인데 실제 주문이 이미 PRINTING·COMPLETED면 서버가
    // QUEUED를 재제작 되돌림으로 보고 사유·귀책이 없다며 400을 준다(order-status.service.ts). 입력 오류가 아니라 상태가 바뀐 경우다
    // (화면이 QUEUED인데 실제로는 이미 PRINTING 이후이면 서버는 같은 상태 외의 요청을 409로 거절한다)
    case 'VALIDATION_FAILED':
      return failure(
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
        { outdated: true, closeDialog: true },
      );
    case 'NOT_FOUND':
      return failure('주문을 찾을 수 없어요. 목록에서 다시 확인해주세요.', {
        outdated: true,
        closeDialog: true,
      });
    case 'FORBIDDEN':
      return failure(
        '상태를 바꿀 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
      );
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return failure('로그인이 만료됐어요. 다시 로그인해주세요.');
    case 'IDEMPOTENCY_KEY_IN_PROGRESS':
      return failure('같은 요청을 처리하고 있어요. 잠시 후 다시 눌러주세요.');
    case 'IDEMPOTENCY_KEY_REUSED':
      return failure('요청을 새로 만들었어요. 한 번 더 눌러주세요.');
    case 'RATE_LIMITED':
      return failure('요청이 많아요. 잠시 후 다시 시도해주세요.');
    case NETWORK_ERROR:
      // 요청이 서버에 닿았는지 모른다. 화면을 다시 받아 처리 여부를 보고, 같은 요청을 다시 누르면 중복 없이 처리된다
      return failure(
        '서버에 연결할 수 없어요. 처리됐는지 확인하려고 화면을 다시 불러올게요. 연결을 확인하고 다시 눌러주세요.',
        { outdated: true },
      );
    default:
      return failure(GENERIC);
  }
}
