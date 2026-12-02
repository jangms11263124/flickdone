'use client';

import { Money } from '@/components/ui/amount';
import type { ConfirmOrderPaymentRequest } from '../api/order-payment-api';
import type { PaymentConfirmFailure } from '../utils/payment-confirm-error';
import {
  validatePaymentConfirm,
  type PaymentPurpose,
} from '../utils/payment-confirm-form';
import { MoneyRecordDialog, MoneyRecordForm } from './ops-money-record-dialog';

/** 목적별 문구. 재제작 입금은 결제 상태를 바꾸지 않고 다음 출력만 가능하게 한다 (docs/api.md 8장) */
const COPY: Record<
  PaymentPurpose,
  { title: string; description: string; amountLabel: string }
> = {
  ORDER: {
    title: '입금을 확인할까요?',
    description:
      '확인하면 결제 상태가 결제 완료로 바뀌고 고객에게 결제 확인 알림이 가요.',
    amountLabel: '청구 금액(부가세 포함)',
  },
  REMAKE: {
    title: '추가 청구 입금을 확인할까요?',
    description:
      '확인하면 재제작 추가 청구가 결제된 것으로 기록되고 고객에게 알림이 가요. 결제 상태는 그대로이고, 제작 대기 주문은 다시 출력할 수 있어요.',
    amountLabel: '미납 추가 청구(부가세 포함)',
  },
};

/** 입금 시각 기본값은 지금이지만, 입금 시각이 따로 있으면 고친다. 결제 수단은 MVP의 수동 입금 기준 기본값(계좌이체)이다 */
const LABELS = { amount: '입금액 (원)', method: '결제 수단', at: '입금 시각' };

type Props = {
  open: boolean;
  orderNo: string;
  /** 무엇의 입금인가: 주문 대금(ORDER) · 재제작 추가 청구(REMAKE) */
  purpose: PaymentPurpose;
  /** 입금액이 같아야 하는 금액(부가세 포함). 주문 대금은 청구 금액, 재제작은 미납 추가 청구. 응답으로만 계산한다 */
  expectedAmount: number;
  /** 요청 중이면 닫기 · 중복 제출을 막는다 */
  pending: boolean;
  /** 서버가 거절한 이유. 입력 검증 오류와 별개로 대화상자 안에 보인다 */
  failure: PaymentConfirmFailure | null;
  onOpenChange: (open: boolean) => void;
  /** 닫힐 때 포커스를 어디로 돌릴지. 안 주면 연 버튼으로 돌아가고, 처리 결과 안내가 있으면 거기로 옮긴다(focusOutcomeOnClose) */
  onCloseAutoFocus?: (event: Event) => void;
  onSubmit: (body: ConfirmOrderPaymentRequest) => void;
};

/**
 * 입금 확인 대화상자 (주문 대금 ORDER · 재제작 추가 청구 REMAKE). 금액 · 결제 수단 · 입금 시각 · 메모를 받는다.
 * 입력은 열 때마다 새로 채워지고, 요청 중에는 닫히지 않아 결과를 놓치지 않는다. 실패하면 입력을 둔 채 이유를 보여 준다.
 */
export function OpsPaymentConfirmDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  pending,
  ...form
}: Readonly<Props>) {
  return (
    <MoneyRecordDialog
      open={open}
      pending={pending}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ConfirmForm pending={pending} {...form} />
    </MoneyRecordDialog>
  );
}

function ConfirmForm({
  orderNo,
  purpose,
  expectedAmount,
  pending,
  failure,
  onSubmit,
}: Readonly<Omit<Props, 'open' | 'onOpenChange' | 'onCloseAutoFocus'>>) {
  const copy = COPY[purpose];
  return (
    <MoneyRecordForm
      title={copy.title}
      description={
        <>
          주문 <span className="font-mono">{orderNo}</span> · {copy.description}{' '}
          확인한 뒤에는 이 화면에서 되돌릴 수 없어요.
        </>
      }
      labels={LABELS}
      atName="paidAt"
      amountDescription={
        <>
          {copy.amountLabel} <Money amount={expectedAmount} />과 같아야 해요.
        </>
      }
      submitText="입금 확인하기"
      loadingText="확인하는 중"
      pending={pending}
      failure={failure}
      validate={({ amount, method, at, memo }) =>
        validatePaymentConfirm({ amount, method, paidAt: at, memo }, purpose)
      }
      onSubmit={onSubmit}
    />
  );
}
