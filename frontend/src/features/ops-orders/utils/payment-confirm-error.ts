import {
  describeMoneyRecordFailure,
  moneyRecordFailure,
  type MoneyRecordFailure,
} from './money-record-error';
import type { PaymentPurpose } from './payment-confirm-form';

/**
 * 입금 확인 실패. outdated는 이미 확인됨 · 취소/반려됨 · 주문 없음, 또는 처리됐는지 모르는 연결 실패일 때 켜진다.
 * field는 서버가 입금액이 다르다고 했을 때 입금액 칸에 붙인다.
 */
export type PaymentConfirmFailure = MoneyRecordFailure;

const GENERIC = '입금을 확인하지 못했어요. 잠시 후 다시 시도해주세요.';

/** 금액이 다르다(400) · 이미 확인됨(409)은 어떤 청구의 입금인지에 따라 문구가 다르다 */
const BY_PURPOSE = {
  ORDER: {
    mismatch:
      '입금액이 이 주문의 청구 금액(부가세 포함)과 달라요. 입금 내역을 다시 확인해주세요.',
    confirmed: '이미 입금이 확인된 주문이에요. 최신 내용을 불러왔어요.',
  },
  REMAKE: {
    mismatch:
      '입금액이 미납 추가 청구(부가세 포함)와 달라요. 입금 내역을 다시 확인해주세요.',
    confirmed:
      '미납 추가 청구가 없어요. 이미 입금이 확인됐을 수 있어요. 최신 내용을 불러왔어요.',
  },
} as const;

/**
 * 입금 확인(POST /orders/{orderNo}/payments/confirm) 실패를 운영자 문구로 바꾼다 (docs/api.md 8장 에러, 11장).
 * 금액이 다르다(400) · 이미 확인됨 · 취소/반려된 주문(409)이 업무 오류다.
 * 주문 대금(ORDER)과 재제작 추가 청구(REMAKE)는 같은 코드를 쓰므로 목적으로 문구를 나눈다.
 */
export function paymentConfirmFailure(
  error: unknown,
  purpose: PaymentPurpose = 'ORDER',
): PaymentConfirmFailure {
  const copy = BY_PURPOSE[purpose];
  return describeMoneyRecordFailure(error, {
    generic: GENERIC,
    forbidden:
      '입금을 확인할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    specific: (code) => {
      switch (code) {
        case 'PAYMENT_AMOUNT_MISMATCH':
          return moneyRecordFailure(copy.mismatch, { field: 'amount' });
        case 'PAYMENT_ALREADY_CONFIRMED':
          return moneyRecordFailure(copy.confirmed, {
            outdated: true,
            closeDialog: true,
          });
        case 'INVALID_STATUS_TRANSITION':
          return moneyRecordFailure(
            '취소되거나 반려된 주문이라 입금을 확인할 수 없어요. 최신 내용을 불러왔어요.',
            { outdated: true, closeDialog: true },
          );
        default:
          return undefined;
      }
    },
  });
}
