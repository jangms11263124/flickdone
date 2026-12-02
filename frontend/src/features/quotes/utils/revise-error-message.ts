import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import type { ConditionLock } from '../hooks/use-condition-estimate';
import { itemName } from './finalize-error-message';
import { reviewReasonsFromDetails, type ReviewReason } from './review-reasons';

/** 다음 차수 견적을 받지 못했을 때 화면이 할 일 */
export type ReviseFailure =
  /** 더는 바꿀 수 없다. 대화상자 본문이 안내로 바뀐다(만료: 새 견적 받기 · 그 밖: 견적서 다시 불러오기) */
  | { kind: 'locked'; lock: ConditionLock }
  /** 운영자 확인으로 넘어가는 변경인데 확인을 받지 않았다. 확인 창을 띄운다(사유는 details.reviewReasons) */
  | { kind: 'confirm'; reasons: ReviewReason[] | null }
  /** 비회원이 운영자 확인으로 넘어가는 변경을 받으려 했다. 로그인으로 보낸다 */
  | { kind: 'login' }
  /** 버튼 위 빨간 문구. itemNo가 있으면 그 품목 탭을 연다. canRetry가 false면 다시 눌러도 같아 버튼을 잠근다 */
  | {
      kind: 'message';
      message: string;
      itemNo: number | null;
      canRetry: boolean;
    };

const TRY_AGAIN = '견적을 받지 못했어요. 잠시 후 다시 시도해주세요.';

function message(
  text: string,
  itemNo: number | null = null,
  canRetry = true,
): ReviseFailure {
  return { kind: 'message', message: text, itemNo, canRetry };
}

function itemNoOf(details: Record<string, unknown>) {
  return typeof details.itemNo === 'number' ? details.itemNo : null;
}

/**
 * 조건 바꾸기 저장(POST /revisions) 실패를 할 일로 바꾼다 (docs/api.md 5장 revisions 에러, 11장).
 * 만료(410) · 상태 바뀜(409) · 그사이 다른 차수가 생김(409)은 다시 눌러도 같아 잠그고, 수량 · 적층 두께 같은 조건 오류는 그 품목을 고르게 한다
 */
export function reviseFailure(
  error: unknown,
  nameOf: (itemNo: number) => string | undefined,
): ReviseFailure {
  if (!isApiError(error)) return message(TRY_AGAIN);
  switch (error.code) {
    case 'REVIEW_CONFIRMATION_REQUIRED':
      return {
        kind: 'confirm',
        reasons: reviewReasonsFromDetails(error.details),
      };
    case 'LOGIN_REQUIRED':
      return { kind: 'login' };
    case 'QUOTE_EXPIRED':
      return { kind: 'locked', lock: 'expired' };
    // 검토 · 주문으로 상태가 바뀜, 다른 창에서 먼저 바꿈(화면의 차수가 지난 것), 이 견적에 닿을 수 없음
    case 'QUOTE_NOT_EDITABLE':
    case 'QUOTE_REVISION_CHANGED':
    case 'NOT_FOUND':
      return { kind: 'locked', lock: 'notEditable' };
    // 수량 범위 · 지원하지 않는 적층 두께 · 쓸 수 없게 된 재질
    case 'VALIDATION_FAILED':
      return message(
        `${itemName(error.details, nameOf)}의 조건을 다시 골라주세요.`,
        itemNoOf(error.details),
      );
    case 'MATERIAL_FINISH_INCOMPATIBLE':
      return message(
        `${itemName(error.details, nameOf)}: 고른 재질에는 쓸 수 없는 후처리가 있어요.`,
        itemNoOf(error.details),
      );
    case 'FILE_INVALID':
    case 'FILE_DELETED':
      return message(
        `${itemName(error.details, nameOf)}을 읽을 수 없어요. 새 견적을 받아주세요.`,
        itemNoOf(error.details),
        false,
      );
    case 'IDEMPOTENCY_KEY_IN_PROGRESS':
      return message('견적을 받고 있어요. 잠시 후 다시 눌러주세요.');
    case 'RATE_LIMITED':
      return message(RATE_LIMITED_MESSAGE);
    case NETWORK_ERROR:
      return message(
        '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
      );
    default:
      return message(TRY_AGAIN);
  }
}

/**
 * 다음 시도에 새 멱등성 키를 쓸지. 서버가 분명히 거절했으면(4xx) 새 키로, 처리 중 · 연결 실패 · 5xx는 같은 키로 다시 보낸다.
 * 확인이 필요하다는 409는 키에 남지 않아 acceptReview를 붙여 같은 키로 보내도 된다 (docs/api.md 0장 멱등성, 5장 revisions)
 */
export function dropsIdempotencyKey(error: unknown) {
  return (
    isApiError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS' &&
    error.code !== 'REVIEW_CONFIRMATION_REQUIRED'
  );
}
