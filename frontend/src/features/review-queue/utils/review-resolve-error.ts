import { NETWORK_ERROR, isApiError } from '@/lib/api/api-error';

export type ReviewResolveAction = 'approve' | 'reject' | 'adjust';

export type ReviewResolveFailure = {
  message: string;
  /** 다른 운영자가 먼저 처리했다(409). 대화상자를 닫고 최신 상태를 보여 줘야 한다 */
  alreadyResolved: boolean;
  /**
   * 화면 상태가 서버와 달랐거나 달라졌을 수 있다. 다시 조회해 승인 불가 사유를 갱신하거나,
   * 처리됐는지 모르는 네트워크 오류에서 처리 여부를 확인해야 한다
   */
  outdated: boolean;
  /** 서버가 거절한 품목 번호(조정). 입력 화면에서 그 품목에 표시한다. 품목을 가리키지 않으면 없다 */
  itemNos?: number[];
  /** 정책(재질·후공정·두께)이 바뀌어 선택지가 달라졌을 수 있다. 최신 정책을 다시 받아야 한다 */
  policyStale?: boolean;
};

/** details.itemNos(여러 개) 또는 details.itemNo(하나)가 가리키는 품목 번호. 없으면 빈 배열 */
function itemNosOf(details: Record<string, unknown>): number[] {
  const nos: unknown[] = Array.isArray(details.itemNos)
    ? details.itemNos
    : [details.itemNo];
  return nos.filter((no): no is number => Number.isInteger(no));
}

function itemsText(nos: number[]) {
  return nos.length > 0 ? `품목 ${nos.join(', ')}` : '일부 품목';
}

const GENERIC = '처리하지 못했어요. 잠시 후 다시 시도해주세요.';

/**
 * 승인·반려·조정 실패를 운영자 문구로 바꾼다 (docs/api.md 6장, 11장 에러 코드).
 * 승인 불가 사유(가격 없음·비활성 재질·삭제/무효 파일)는 화면이 미리 막지만,
 * 다른 운영자의 조정·정책 변경으로 서버 판단이 달라진 경우를 여기서 풀어 준다.
 */
export function reviewResolveFailure(
  error: unknown,
  action: ReviewResolveAction,
): ReviewResolveFailure {
  const failure = (
    message: string,
    flags: Partial<Omit<ReviewResolveFailure, 'message'>> = {},
  ): ReviewResolveFailure => ({
    message,
    alreadyResolved: false,
    outdated: false,
    ...flags,
  });
  if (!isApiError(error)) return failure(GENERIC);
  const nos = itemNosOf(error.details);
  // 서버가 가리킨 품목이 있으면 입력 화면이 그 품목에 표시한다
  const items = nos.length > 0 ? { itemNos: nos } : {};
  const verb = action === 'adjust' ? '조정' : '승인';
  switch (error.code) {
    case 'REVIEW_ALREADY_RESOLVED':
      return failure(
        '다른 운영자가 이미 처리한 검토 건이에요. 최신 상태를 불러왔어요.',
        { alreadyResolved: true },
      );
    case 'PROHIBITED_KEYWORD_REJECT_ONLY':
      // details가 없다. 사유는 상세에 이미 있어 다시 조회해도 달라지지 않고, 다시 시도해도 계속 실패한다
      return failure('금지 키워드가 있는 견적이라 반려만 할 수 있어요.');
    case 'QUOTE_PRICE_REQUIRED':
      return failure(
        `${itemsText(nos)}에 가격이 없어 승인할 수 없어요. 품목 조정으로 단가를 정해주세요.`,
        { outdated: true },
      );
    case 'FILE_DELETED':
      return failure(
        `${itemsText(nos)}의 원본 파일이 삭제돼 ${verb}할 수 없어요. 반려하거나 파일을 바꾼 뒤 다시 시도해주세요.`,
        { outdated: true, ...items },
      );
    case 'FILE_INVALID':
      return failure(
        `${itemsText(nos)}의 파일을 읽을 수 없어 ${verb}할 수 없어요. 반려하거나 파일을 바꾼 뒤 다시 시도해주세요.`,
        { outdated: true, ...items },
      );
    case 'VALIDATION_FAILED':
      // 승인의 400은 비활성화된 재질·후공정 품목(details.itemNos)이다. 반려의 400은 입력 형식 오류다
      if (action === 'approve' && nos.length > 0)
        return failure(
          `${itemsText(nos)}의 재질 또는 후공정이 더 이상 쓸 수 없어 승인할 수 없어요. 품목 조정으로 옵션을 바꿔주세요.`,
          { outdated: true },
        );
      // 조정의 400은 입력 검사를 지났는데도 서버가 거절한 경우라, 그 사이 정책이 바뀌었을 가능성이 크다
      if (action === 'adjust' && nos.length > 0)
        return failure(
          `${itemsText(nos)}의 입력을 서버가 받아들이지 않았어요. 재질·후공정이 비활성화됐거나 지원하지 않는 두께일 수 있어 최신 정책을 다시 불러왔어요. 선택을 확인해주세요.`,
          { policyStale: true, ...items },
        );
      return failure('입력한 내용을 다시 확인해주세요.');
    case 'MATERIAL_FINISH_INCOMPATIBLE':
      return failure(
        `${itemsText(nos)}: 고른 재질에서 쓸 수 없는 후공정이 있어요. 최신 정책을 다시 불러왔어요. 후공정을 다시 골라주세요.`,
        { policyStale: true, ...items },
      );
    case 'QUOTE_NOT_READY':
      return failure(
        `${itemsText(nos)}의 분석이 아직 끝나지 않았어요. 분석이 끝난 뒤 다시 시도해주세요.`,
        { outdated: true, ...items },
      );
    case 'UNIT_CONVERSION_REQUIRED':
      return failure(
        `${itemsText(nos)}는 INCH 파일인데 mm 출력용 파일이 없어 조정할 수 없어요. 파일을 다시 분석하거나 반려해주세요.`,
        { outdated: true, ...items },
      );
    case 'POLICY_UNAVAILABLE':
      return failure(
        '활성 단가 정책이 없어 조정할 수 없어요. 관리자에게 정책을 확인해달라고 요청해주세요.',
      );
    case 'NOT_FOUND':
      return failure('검토 건을 찾을 수 없어요. 목록을 새로고침해주세요.');
    case 'FORBIDDEN':
      return failure('처리 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.');
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return failure('로그인이 만료됐어요. 다시 로그인해주세요.');
    case 'RATE_LIMITED':
      return failure('요청이 많아요. 잠시 후 다시 시도해주세요.');
    case NETWORK_ERROR:
      // 요청이 서버에 닿았는지 모른다. 화면을 다시 조회해 처리 여부를 확인한다
      return failure(
        '서버에 연결할 수 없어요. 처리됐는지 확인하려고 화면을 다시 불러올게요. 연결을 확인하고 다시 시도해주세요.',
        { outdated: true },
      );
    default:
      return failure(GENERIC);
  }
}
