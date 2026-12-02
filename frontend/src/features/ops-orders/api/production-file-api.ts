import { apiRequest } from '@/lib/api';
import type { ApiResponse } from '@/shared/types/api';

type Path = '/orders/{orderNo}/items/{itemNo}/production-file';

/** 5분짜리 서명 URL과 단위. 출력용 파일의 단위는 늘 mm(MM)다 */
export type ProductionFile = ApiResponse<Path, 'get'>;

/**
 * 출력용 파일 서명 URL (GET /orders/{orderNo}/items/{itemNo}/production-file, docs/api.md 7장).
 * itemNo는 품목의 전체 번호 문자열(ORD-261020-0003-01)이다. 서버가 품목에 기록된 mm 출력용 파일을 고르고,
 * 없으면 단위가 MM인 원본만 준다(그 밖은 409 UNIT_CONVERSION_REQUIRED). 화면은 원본으로 바꿔 받지 않는다.
 * 서명 URL은 5분만 열려 있어 받을 때마다 새로 요청한다(저장해 두고 다시 쓰지 않는다)
 */
export function fetchProductionFile(
  orderNo: string,
  itemNo: string,
  signal?: AbortSignal,
): Promise<ProductionFile> {
  return apiRequest<ProductionFile>(
    `/orders/${encodeURIComponent(orderNo)}/items/${encodeURIComponent(itemNo)}/production-file`,
    { signal },
  );
}
