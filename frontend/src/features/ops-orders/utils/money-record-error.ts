import { NETWORK_ERROR, isApiError } from '@/lib/api/api-error';

/**
 * 결제 카드에서 돈이 오간 것을 기록하는 요청(입금 확인 · 환불 완료 기록)의 실패를 운영자 문구로 바꾼 결과.
 * 두 요청은 실패 모양과 공통 오류(멱등 키 · 검증 · 주문 없음 · 권한 · 로그인 · 요청 제한 · 연결 실패)가 같다.
 */
export type MoneyRecordFailure = {
  message: string;
  /** 금액 칸에 붙일 오류(서버가 금액이 다르다고 했다). 있으면 대화상자 아래 일반 오류에는 보이지 않는다 */
  field?: 'amount';
  /** 화면이 서버와 달랐거나 달라졌을 수 있다. 주문 · 결제를 다시 받아야 한다 */
  outdated: boolean;
  /** 다시 눌러도 같은 결과라서 대화상자를 닫고 이유를 카드에 보인다 */
  closeDialog: boolean;
};

export function moneyRecordFailure(
  message: string,
  flags: Partial<Omit<MoneyRecordFailure, 'message'>> = {},
): MoneyRecordFailure {
  return { message, outdated: false, closeDialog: false, ...flags };
}

type MoneyRecordCopy = {
  /** 알 수 없는 실패 · 서버 오류 문구 */
  generic: string;
  /** 권한이 없을 때(403) 문구 */
  forbidden: string;
  /** 이 요청에만 있는 업무 오류. 해당하지 않는 코드면 undefined */
  specific: (code: string) => MoneyRecordFailure | undefined;
};

/** 요청별 업무 오류를 먼저 보고, 나머지는 두 요청에 공통인 문구로 바꾼다 (docs/api.md 8장 에러, 11장) */
export function describeMoneyRecordFailure(
  error: unknown,
  copy: MoneyRecordCopy,
): MoneyRecordFailure {
  if (!isApiError(error)) return moneyRecordFailure(copy.generic);
  const specific = copy.specific(error.code);
  if (specific) return specific;
  switch (error.code) {
    case 'IDEMPOTENCY_KEY_IN_PROGRESS':
      return moneyRecordFailure(
        '같은 요청을 처리하고 있어요. 잠시 후 다시 눌러주세요.',
      );
    case 'IDEMPOTENCY_KEY_REUSED':
      return moneyRecordFailure('요청을 새로 만들었어요. 한 번 더 눌러주세요.');
    case 'VALIDATION_FAILED':
      return moneyRecordFailure('입력한 내용을 다시 확인해주세요.');
    case 'NOT_FOUND':
      return moneyRecordFailure(
        '주문을 찾을 수 없어요. 목록에서 다시 확인해주세요.',
        { outdated: true, closeDialog: true },
      );
    case 'FORBIDDEN':
      return moneyRecordFailure(copy.forbidden);
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return moneyRecordFailure('로그인이 만료됐어요. 다시 로그인해주세요.');
    case 'RATE_LIMITED':
      return moneyRecordFailure('요청이 많아요. 잠시 후 다시 시도해주세요.');
    case NETWORK_ERROR:
      // 요청이 서버에 닿았는지 모른다. 화면을 다시 받아 처리 여부를 보고, 같은 입력으로 다시 누르면 중복 없이 처리된다
      return moneyRecordFailure(
        '서버에 연결할 수 없어요. 처리됐는지 확인하려고 화면을 다시 불러올게요. 연결을 확인하고 다시 눌러주세요.',
        { outdated: true },
      );
    default:
      return moneyRecordFailure(copy.generic);
  }
}
