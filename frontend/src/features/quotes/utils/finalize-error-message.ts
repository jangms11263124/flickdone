import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';

/** details.itemNo가 가리키는 파일 이름. 모르면 '한 파일' */
export function itemName(
  details: Record<string, unknown>,
  nameOf: (itemNo: number) => string | undefined,
) {
  const itemNo = details.itemNo;
  return (typeof itemNo === 'number' && nameOf(itemNo)) || '한 파일';
}

/**
 * 품목 빼기 실패 문구 (docs/api.md DELETE /quotes/{quoteNo}/items/{itemNo}).
 * 없거나 이미 뺀 품목(404) · 견적을 받은 요청(409)은 견적을 다시 읽어 맞추고, 그 밖에는 다시 빼볼 수 있다
 */
export function removeItemErrorMessage(error: unknown) {
  if (isApiError(error, 'NOT_FOUND')) return '이미 빠진 파일이에요.';
  if (
    isApiError(error, 'QUOTE_NOT_EDITABLE') ||
    isApiError(error, NETWORK_ERROR) ||
    isApiError(error, 'RATE_LIMITED')
  ) {
    return quoteEditErrorMessage(error, () => undefined);
  }
  return '파일을 빼지 못했어요. 잠시 후 다시 시도해주세요.';
}

/**
 * 견적 받기 · 옵션 저장 실패를 고객 문구로 바꾼다
 * (docs/api.md finalize · PATCH 품목 에러, docs/quote-api-guide.md "대기·실패·재시도")
 */
export function quoteEditErrorMessage(
  error: unknown,
  nameOf: (itemNo: number) => string | undefined,
) {
  if (!isApiError(error)) {
    return '처리하지 못했어요. 잠시 후 다시 시도해주세요.';
  }
  switch (error.code) {
    case 'QUOTE_NOT_READY':
      return '분석이 끝나지 않은 파일이 있어요. 끝나면 다시 눌러주세요.';
    case 'VALIDATION_FAILED':
      return `${itemName(error.details, nameOf)}의 조건을 다시 확인해주세요.`;
    case 'MATERIAL_FINISH_INCOMPATIBLE':
      return `${itemName(error.details, nameOf)}: 고른 재질에는 쓸 수 없는 후처리가 있어요.`;
    case 'FILE_INVALID':
    case 'FILE_DELETED':
      return `${itemName(error.details, nameOf)}을 읽을 수 없어요. 파일을 바꿔주세요.`;
    case 'QUOTE_NOT_EDITABLE':
      return '이미 견적을 받은 요청이에요. 견적서로 이동할게요.';
    case 'RATE_LIMITED':
      return RATE_LIMITED_MESSAGE;
    case NETWORK_ERROR:
      return '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.';
    default:
      return '처리하지 못했어요. 잠시 후 다시 시도해주세요.';
  }
}
