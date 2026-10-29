import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';

/** 견적 만들기 실패를 고객 문구로 바꾼다 (docs/api.md 5장 POST /quotes 에러) */
export function createQuoteErrorMessage(error: unknown) {
  if (isApiError(error, 'RATE_LIMITED')) {
    switch (error.details.reason) {
      case 'DRAFT_LIMIT':
        return '만들던 견적이 너무 많아 새 견적을 만들 수 없어요.';
      // 비회원은 진행 중 견적 20개 (docs/api.md 2장 비회원 세션 남용 방지)
      case 'GUEST_DRAFT_LIMIT':
        return '비회원은 견적을 20개까지 만들 수 있어요. 로그인하면 더 만들 수 있어요.';
      case 'DAILY_QUOTE_LIMIT':
        return '오늘 만들 수 있는 견적 수를 넘었어요. 내일 다시 시도해주세요.';
      default:
        return RATE_LIMITED_MESSAGE;
    }
  }
  if (
    isApiError(error, 'FILE_NOT_READY') ||
    isApiError(error, 'FILE_INVALID') ||
    isApiError(error, 'FILE_DELETED')
  ) {
    return '견적에 넣을 수 없는 파일이 있어요. 파일을 다시 올려주세요.';
  }
  if (isApiError(error, NETWORK_ERROR)) {
    return '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.';
  }
  return '견적을 만들지 못했어요. 잠시 후 다시 시도해주세요.';
}
