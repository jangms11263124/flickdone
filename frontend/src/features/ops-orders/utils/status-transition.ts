import { orderStatusDisplay } from '@/components/status/status-display';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import type { StatusTarget } from '../api/order-status-api';

/** 화면에 보이는 한 단계 전이의 문구 */
export type TransitionCopy = {
  to: StatusTarget;
  /** 이 전이가 떠나는 상태. 성공 직후 새 상세가 오기 전까지 이 상태에서는 버튼을 숨긴다 */
  from: OrderDetail['status'];
  /** 버튼 글자 */
  button: string;
  dialogTitle: string;
  dialogDescription: string;
  confirm: string;
  /** 처리 중 버튼 글자 */
  confirming: string;
  /** 성공 알림 */
  done: string;
};

/** 운영자 배지는 상태 코드만 보이므로, 문장에서는 한글 이름과 코드를 함께 적어 배지와 맞춘다 */
const label = (status: OrderDetail['status']) =>
  `${orderStatusDisplay(status, 'customer').label}(${status})`;

const REVIEW: TransitionCopy = {
  to: 'REVIEWING',
  from: 'RECEIVED',
  button: '검토 시작',
  dialogTitle: '검토를 시작할까요?',
  dialogDescription: `주문 상태가 ${label('RECEIVED')}에서 ${label('REVIEWING')}으로 바뀌어요. 이 화면에서 되돌릴 수 없어요.`,
  confirm: '검토 시작하기',
  confirming: '시작하는 중',
  done: '검토를 시작했어요.',
};

const QUEUE: TransitionCopy = {
  to: 'QUEUED',
  from: 'REVIEWING',
  button: '제작 대기로 전환',
  dialogTitle: '제작 대기로 바꿀까요?',
  dialogDescription: `결제가 확인된 주문이에요. 주문 상태가 ${label('REVIEWING')}에서 ${label('QUEUED')}로 바뀌고 출력할 수 있게 돼요. 이 화면에서 되돌릴 수 없어요.`,
  confirm: '제작 대기로 바꾸기',
  confirming: '바꾸는 중',
  done: '제작 대기로 바꿨어요.',
};

/** 서버가 이미 그 상태라고 답했다(다른 운영자가 먼저 처리, DUPLICATE) */
export const alreadyDone = (to: StatusTarget) =>
  `이미 ${label(to)} 상태예요. 최신 내용을 불러왔어요.`;

export type TransitionOffer =
  /** 지금 누를 수 있다 */
  | { kind: 'ready'; copy: TransitionCopy }
  /** 다음 전이가 있지만 조건이 안 맞는다. 이유를 안내하고 버튼은 두지 않는다 */
  | { kind: 'blocked'; copy: TransitionCopy; reason: string };

/**
 * 이 주문 상태에서 운영자가 할 수 있는 다음 한 단계 (docs/api.md 7장 운영자 전이).
 * - 접수(RECEIVED) → 검토 시작
 * - 확인 중(REVIEWING) → 제작 대기. 결제 완료(PAID)일 때만, 아니면 안내
 * 제작 중 이후 · 반려 · 취소는 이 화면의 범위가 아니라 null이다. 서버도 같은 조건을 다시 확인한다.
 */
export function transitionOffer(
  order: Pick<OrderDetail, 'status' | 'paymentStatus'>,
): TransitionOffer | null {
  if (order.status === 'RECEIVED') return { kind: 'ready', copy: REVIEW };
  if (order.status === 'REVIEWING') {
    return order.paymentStatus === 'PAID'
      ? { kind: 'ready', copy: QUEUE }
      : {
          kind: 'blocked',
          copy: QUEUE,
          reason:
            '결제가 확인된 주문만 제작 대기로 바꿀 수 있어요. 결제 카드에서 입금을 먼저 확인해주세요.',
        };
  }
  return null;
}

/** 대화상자를 연 전이의 문구 */
export function copyFor(to: StatusTarget): TransitionCopy {
  return to === 'REVIEWING' ? REVIEW : QUEUE;
}
