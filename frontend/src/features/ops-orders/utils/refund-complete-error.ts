import {
  describeMoneyRecordFailure,
  moneyRecordFailure,
  type MoneyRecordFailure,
} from './money-record-error';

/**
 * 환불 완료 기록 실패. outdated는 이미 기록됨 · 주문 없음, 또는 처리됐는지 모르는 연결 실패일 때 켜진다.
 * field는 서버가 환불액이 결제 금액과 다르다고 했을 때 환불액 칸에 붙인다.
 */
export type RefundCompleteFailure = MoneyRecordFailure;

const GENERIC = '환불 완료를 기록하지 못했어요. 잠시 후 다시 시도해주세요.';

/**
 * 환불 완료 기록(POST /orders/{orderNo}/payments/refund-complete) 실패를 운영자 문구로 바꾼다 (docs/api.md 8장 에러, 11장).
 * 금액이 다르다(400) · 환불 대기가 아니다(409)가 업무 오류다. 서버가 실제 결제액을 확인하지 못하면 500이라 일반 문구로 둔다.
 */
export function refundCompleteFailure(error: unknown): RefundCompleteFailure {
  return describeMoneyRecordFailure(error, {
    generic: GENERIC,
    forbidden:
      '환불 완료를 기록할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    specific: (code) => {
      switch (code) {
        case 'PAYMENT_AMOUNT_MISMATCH':
          return moneyRecordFailure(
            '환불액이 이 주문의 결제 금액(부가세 포함)과 달라요. 전액 환불한 내역을 다시 확인해주세요.',
            { field: 'amount' },
          );
        case 'REFUND_NOT_PENDING':
          return moneyRecordFailure(
            '환불 대기 상태가 아니에요. 이미 환불 완료로 기록됐을 수 있어요. 최신 내용을 불러왔어요.',
            { outdated: true, closeDialog: true },
          );
        default:
          return undefined;
      }
    },
  });
}
