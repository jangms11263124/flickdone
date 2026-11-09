import { orderStatusDisplay } from '@/components/status/status-display';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import type {
  ClosingTarget,
  ProgressTarget,
  StatusTarget,
} from '../api/order-status-api';

/** 화면에 보이는 한 단계 전이의 문구 */
export type TransitionCopy<Target extends StatusTarget = StatusTarget> = {
  to: Target;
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

type ProgressCopy = TransitionCopy<ProgressTarget> & {
  from: OrderDetail['status'];
};

/** 운영자 배지는 상태 코드만 보이므로, 문장에서는 한글 이름과 코드를 함께 적어 배지와 맞춘다 */
const label = (status: OrderDetail['status']) =>
  `${orderStatusDisplay(status, 'customer').label}(${status})`;

const REVIEW: ProgressCopy = {
  to: 'REVIEWING',
  from: 'RECEIVED',
  button: '검토 시작',
  dialogTitle: '검토를 시작할까요?',
  dialogDescription: `주문 상태가 ${label('RECEIVED')}에서 ${label('REVIEWING')}으로 바뀌어요. 이 화면에서 되돌릴 수 없어요.`,
  confirm: '검토 시작하기',
  confirming: '시작하는 중',
  done: '검토를 시작했어요.',
};

const QUEUE: ProgressCopy = {
  to: 'QUEUED',
  from: 'REVIEWING',
  button: '제작 대기로 전환',
  dialogTitle: '제작 대기로 바꿀까요?',
  dialogDescription: `결제가 확인된 주문이에요. 주문 상태가 ${label('REVIEWING')}에서 ${label('QUEUED')}로 바뀌고 출력할 수 있게 돼요. 이 화면에서 되돌릴 수 없어요.`,
  confirm: '제작 대기로 바꾸기',
  confirming: '바꾸는 중',
  done: '제작 대기로 바꿨어요.',
};

const PRINT: ProgressCopy = {
  to: 'PRINTING',
  from: 'QUEUED',
  button: '출력 시작',
  dialogTitle: '출력을 시작할까요?',
  dialogDescription: `주문 상태가 ${label('QUEUED')}에서 ${label('PRINTING')}으로 바뀌어요. 되돌리려면 재제작으로 처리해야 해요.`,
  confirm: '출력 시작하기',
  confirming: '시작하는 중',
  done: '출력을 시작했어요.',
};

const COMPLETE: ProgressCopy = {
  to: 'COMPLETED',
  from: 'PRINTING',
  button: '제작 완료',
  dialogTitle: '제작을 완료 처리할까요?',
  dialogDescription: `주문 상태가 ${label('PRINTING')}에서 ${label('COMPLETED')}로 바뀌어요. 되돌리려면 재제작으로 처리해야 해요.`,
  confirm: '제작 완료하기',
  confirming: '처리하는 중',
  done: '제작 완료로 처리했어요.',
};

const SHIP: ProgressCopy = {
  to: 'SHIPPED',
  from: 'COMPLETED',
  button: '출고',
  dialogTitle: '출고 처리할까요?',
  dialogDescription: `주문 상태가 ${label('COMPLETED')}에서 ${label('SHIPPED')}로 바뀌어요. 출고한 주문은 더 이상 상태를 바꿀 수 없어요.`,
  confirm: '출고하기',
  confirming: '출고하는 중',
  done: '출고 처리했어요.',
};

const REJECT: TransitionCopy<'REJECTED'> = {
  to: 'REJECTED',
  button: '주문 반려',
  dialogTitle: '주문을 반려할까요?',
  dialogDescription:
    '반려한 주문은 되돌릴 수 없어요. 고객에게 반려 메일이 가요.',
  confirm: '주문 반려하기',
  confirming: '반려하는 중',
  done: '주문을 반려했어요.',
};

const CANCEL: TransitionCopy<'CANCELLED'> = {
  to: 'CANCELLED',
  button: '주문 취소',
  dialogTitle: '주문을 취소할까요?',
  dialogDescription:
    '취소한 주문은 되돌릴 수 없어요. 고객에게 취소 메일이 가요.',
  confirm: '주문 취소하기',
  confirming: '취소하는 중',
  done: '주문을 취소했어요.',
};

export function closingActions(
  order: Pick<OrderDetail, 'status' | 'printingStartedAt'>,
): TransitionCopy<ClosingTarget>[] {
  const { status, printingStartedAt } = order;
  const actions: TransitionCopy<ClosingTarget>[] = [];
  if (status === 'REVIEWING') actions.push(REJECT);
  if (
    printingStartedAt === null &&
    (status === 'RECEIVED' || status === 'REVIEWING' || status === 'QUEUED')
  ) {
    actions.push(CANCEL);
  }
  return actions;
}

/** 처음 출력할 때만 하는 경고. 서버가 처음 PRINTING이 되면 printing_started_at을 기록하고, 그 뒤로는 누구도 취소하지 못한다 (api.md 7장) */
const FIRST_PRINT_WARNING =
  '출력을 시작하면 이 주문은 더 이상 취소할 수 없어요.';

/** 서버가 이미 그 상태라고 답했다(다른 운영자가 먼저 처리, DUPLICATE) */
export const alreadyDone = (to: StatusTarget) =>
  `이미 ${label(to)} 상태예요. 최신 내용을 불러왔어요.`;

export type TransitionOffer =
  /** 지금 누를 수 있다 */
  | { kind: 'ready'; copy: ProgressCopy }
  /** 다음 전이가 있지만 조건이 안 맞는다. 이유를 안내하고 버튼은 두지 않는다 */
  | { kind: 'blocked'; copy: ProgressCopy; reason: string };

/**
 * 이 주문 상태에서 운영자가 할 수 있는 다음 한 단계 (docs/api.md 7장 운영자 전이).
 * - 접수(RECEIVED) → 검토 시작
 * - 확인 중(REVIEWING) → 제작 대기. 결제 완료(PAID)일 때만, 아니면 안내
 * - 제작 대기(QUEUED) → 출력 시작. 재제작 추가 청구가 미납이면(remakeCharge.pending) 안내
 * - 제작 중(PRINTING) → 제작 완료, 제작 완료(COMPLETED) → 출고
 * 출고 · 반려 · 취소는 더 바뀌지 않아 null이다. 서버도 같은 조건을 다시 확인한다.
 * 이 목록은 다음 한 단계만 준다: 건너뛰기는 서버가 409로 막는 일이라 버튼 자체를 만들지 않는다.
 */
export function transitionOffer(
  order: Pick<OrderDetail, 'status' | 'paymentStatus' | 'remakeCharge'>,
): TransitionOffer | null {
  switch (order.status) {
    case 'RECEIVED':
      return { kind: 'ready', copy: REVIEW };
    case 'REVIEWING':
      return order.paymentStatus === 'PAID'
        ? { kind: 'ready', copy: QUEUE }
        : {
            kind: 'blocked',
            copy: QUEUE,
            reason:
              '결제가 확인된 주문만 제작 대기로 바꿀 수 있어요. 결제 카드에서 입금을 먼저 확인해주세요.',
          };
    case 'QUEUED':
      // 미납 재제작 청구는 귀책과 상관없이 다시 출력하지 못한다 (서버 PAYMENT_REQUIRED, details.reason REMAKE_CHARGE)
      return order.remakeCharge.pending
        ? {
            kind: 'blocked',
            copy: PRINT,
            reason: '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.',
          }
        : { kind: 'ready', copy: PRINT };
    case 'PRINTING':
      return { kind: 'ready', copy: COMPLETE };
    case 'COMPLETED':
      return { kind: 'ready', copy: SHIP };
    default:
      return null;
  }
}

const COPIES: Record<StatusTarget, TransitionCopy> = {
  REVIEWING: REVIEW,
  QUEUED: QUEUE,
  PRINTING: PRINT,
  COMPLETED: COMPLETE,
  SHIPPED: SHIP,
  REJECTED: REJECT,
  CANCELLED: CANCEL,
};

/**
 * 확인 대화상자의 설명. 출력 시작은 처음 출력할 때(printingStartedAt 없음)만 취소할 수 없게 된다는 경고를 더한다.
 * 재제작 되돌림으로 다시 제작 대기가 된 주문은 이미 취소할 수 없어서, 그 경고를 쓰면 지금은 취소할 수 있는 것처럼 읽힌다.
 */
export function dialogDescriptionFor(
  to: StatusTarget,
  order: Pick<OrderDetail, 'printingStartedAt'>,
): string {
  const { dialogDescription } = copyFor(to);
  if (to !== 'PRINTING' || order.printingStartedAt !== null)
    return dialogDescription;
  const [change, ...rest] = dialogDescription.split('. ');
  return [`${change}.`, FIRST_PRINT_WARNING, ...rest].join(' ');
}

/** 대화상자를 연 전이의 문구 */
export function copyFor(to: StatusTarget): TransitionCopy {
  return COPIES[to];
}
