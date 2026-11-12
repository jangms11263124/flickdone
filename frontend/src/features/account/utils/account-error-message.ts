import { isApiError } from '@/lib/api';
import type { AuthFailure } from '@/features/auth/utils/auth-error-message';
import { invalidFields } from '@/shared/utils/api-validation';
import { PHONE_FORMAT_MESSAGE, type ProfileField } from './profile-form';

// 문구는 토스 UX 라이팅을 따른다: 무엇이 안 됐는지와 할 일만 짧게 (docs/ui-rules.md 8장)
export const PROFILE_SAVE_FAILED_MESSAGE =
  '저장하지 못했어요. 잠시 후 다시 시도해주세요.';
export const WRONG_PASSWORD_MESSAGE = '비밀번호를 다시 확인해주세요.';

/** 내 정보 저장 실패를 고객 문구로 바꾼다 (docs/api.md 2장 PATCH /me 에러) */
export function profileSaveFailure(error: unknown): AuthFailure<ProfileField> {
  const fields = invalidFields(error);
  if (fields.includes('name')) {
    return { message: '이름을 다시 확인해주세요.', field: 'name' };
  }
  if (fields.includes('phone')) {
    return { message: PHONE_FORMAT_MESSAGE, field: 'phone' };
  }
  return { message: PROFILE_SAVE_FAILED_MESSAGE };
}

/** 탈퇴를 막는 항목 (docs/api.md 2장 DELETE /me, 409 ACCOUNT_HAS_ACTIVE_ITEMS의 details.reason) */
export type ActiveItemReason =
  'ORDER_IN_PROGRESS' | 'REFUND_PENDING' | 'QUOTE_IN_REVIEW';

/** 탈퇴할 수 없는 이유와 그 항목을 볼 수 있는 곳 */
export type WithdrawBlock = {
  title: string;
  message: string;
  link: { label: string; href: string };
};

const ACTIVE_ITEM_BLOCKS: Record<ActiveItemReason, WithdrawBlock> = {
  ORDER_IN_PROGRESS: {
    title: '진행 중인 주문이 있어요',
    message: '주문이 발송되거나 취소되면 탈퇴할 수 있어요.',
    link: { label: '내 주문 보기', href: '/orders' },
  },
  REFUND_PENDING: {
    title: '환불을 기다리는 주문이 있어요',
    message: '환불이 끝나면 탈퇴할 수 있어요.',
    link: { label: '내 주문 보기', href: '/orders' },
  },
  QUOTE_IN_REVIEW: {
    title: '검토 중인 견적이 있어요',
    message: '검토가 끝나면 탈퇴할 수 있어요.',
    link: { label: '검토 중인 견적 보기', href: '/quotes?status=IN_REVIEW' },
  },
};

// 모르는 이유(서버가 새 이유를 더함)면 세 가지를 함께 말한다
const UNKNOWN_BLOCK: WithdrawBlock = {
  title: '끝나지 않은 주문이나 견적이 있어요',
  message: '주문 · 환불 · 견적 검토가 모두 끝나면 탈퇴할 수 있어요.',
  link: { label: '내 주문 보기', href: '/orders' },
};

/**
 * 탈퇴 실패를 어디에 어떤 문구로 보일지.
 * - field: 비밀번호 칸 아래 오류(틀린 비밀번호 · 빈 값)
 * - block: 다시 눌러도 같은 결과인 409. 무엇 때문인지와 그 항목을 볼 곳을 보이고 탈퇴 버튼을 잠근다
 * - 그 밖: 제출 버튼 위 알림
 */
export type WithdrawFailure =
  | { kind: 'field'; message: string }
  | { kind: 'block'; block: WithdrawBlock }
  | { kind: 'alert'; message: string };

/** 탈퇴 실패를 고객 문구로 바꾼다 (docs/api.md 2장 DELETE /me 에러) */
export function withdrawFailure(error: unknown): WithdrawFailure {
  if (isApiError(error, 'INVALID_CREDENTIALS')) {
    return { kind: 'field', message: WRONG_PASSWORD_MESSAGE };
  }
  if (isApiError(error, 'ACCOUNT_HAS_ACTIVE_ITEMS')) {
    return { kind: 'block', block: withdrawBlock(error.details.reason) };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    // 비밀번호를 여러 번 틀려 로그인 실패 제한에 걸림 (최대 5분). 무엇이 막혔는지와 언제 풀리는지 알린다
    return {
      kind: 'alert',
      message: '비밀번호를 여러 번 틀렸어요. 5분 뒤에 다시 시도해주세요.',
    };
  }
  if (invalidFields(error).includes('password')) {
    return { kind: 'field', message: WRONG_PASSWORD_MESSAGE };
  }
  return {
    kind: 'alert',
    message: '탈퇴하지 못했어요. 잠시 후 다시 시도해주세요.',
  };
}

/** 409의 details.reason → 고객 문구. 여러 개면 서버가 주문 → 환불 → 견적 순으로 첫 번째만 준다 */
export function withdrawBlock(reason: unknown): WithdrawBlock {
  return isActiveItemReason(reason)
    ? ACTIVE_ITEM_BLOCKS[reason]
    : UNKNOWN_BLOCK;
}

function isActiveItemReason(value: unknown): value is ActiveItemReason {
  return typeof value === 'string' && Object.hasOwn(ACTIVE_ITEM_BLOCKS, value);
}
