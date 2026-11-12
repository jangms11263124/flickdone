import { isApiError } from '@/lib/api';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';

/**
 * 출력용 파일을 받을 수 있는 주문 상태: 제작 대기 · 제작 중 · 제작 완료.
 * 취소 · 반려 · 출고된 주문은 서버가 409 ORDER_NOT_IN_PRODUCTION으로 거절한다 (docs/api.md 7장 출력용 파일)
 */
export function canDownloadProductionFile(
  order: Pick<OrderDetail, 'status'>,
): boolean {
  return (
    order.status === 'QUEUED' ||
    order.status === 'PRINTING' ||
    order.status === 'COMPLETED'
  );
}

export const PRODUCTION_FILE_STATUS_NOTE =
  '출력용 파일은 제작 대기 · 제작 중 · 제작 완료 주문에서만 받을 수 있어요.';

export type ProductionFileFailure = {
  message: string;
  /** 화면이 서버와 달랐다(주문 상태가 바뀜 · 주문 없음). 주문 · 결제 · 이력을 다시 받아야 한다 */
  outdated: boolean;
};

const GENERIC = '출력용 파일을 받지 못했어요. 잠시 후 다시 받아주세요.';

/**
 * 출력용 파일 받기 실패를 운영자 문구로 바꾼다. 서버 message 대신 코드별 문구를 쓴다.
 * 어떤 실패도 원본 파일로 대신 받게 하지 않는다. 일반 미리보기용 파일과 제작용 파일은 다르다
 */
export function productionFileFailure(error: unknown): ProductionFileFailure {
  const failure = (message: string, outdated = false) => ({
    message,
    outdated,
  });
  if (!isApiError(error)) return failure(GENERIC);
  switch (error.code) {
    case 'ORDER_NOT_IN_PRODUCTION':
      return failure(
        `지금은 출력용 파일을 받을 수 없는 주문 상태예요. ${PRODUCTION_FILE_STATUS_NOTE} 최신 내용을 불러왔어요.`,
        true,
      );
    case 'UNIT_CONVERSION_REQUIRED':
      // 주문을 만들 때 같은 규칙으로 검사하고 품목의 출력 분석도 그때 고정되므로, 주문된 품목에서는 데이터가 깨졌을 때만 나온다.
      // 운영자는 주문된 품목을 다시 분석할 수 없어 '다시 분석하라'고 안내하지 않는다
      return failure(
        '출력용 파일 정보가 맞지 않아요. 원본으로 대신 받을 수 없어요. 관리자에게 알려주세요.',
      );
    case 'FILE_DELETED':
      return failure('원본 파일이 삭제돼 출력용 파일을 받을 수 없어요.');
    case 'STORAGE_UNAVAILABLE':
      return failure(
        '파일 저장소에 연결할 수 없어요. 잠시 후 다시 받아주세요.',
      );
    case 'NOT_FOUND':
      return failure(
        '주문이나 품목을 찾을 수 없어요. 최신 내용을 불러왔어요.',
        true,
      );
    case 'FORBIDDEN':
      return failure(
        '출력용 파일을 받을 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
      );
    case 'LOGIN_REQUIRED':
    case 'UNAUTHORIZED':
      return failure('로그인이 끝났어요. 다시 로그인한 뒤 받아주세요.');
    default:
      return failure(GENERIC);
  }
}
