/** 주소의 견적 번호. 깨진 % 시퀀스면 그대로 써서 서버가 "찾을 수 없음"으로 답하게 한다 */
export function decodeQuoteNo(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** 견적서(05 · 06) 주소 */
export function quoteSheetPath(quoteNo: string) {
  return `/quotes/${encodeURIComponent(quoteNo)}`;
}

/** 제작 조건(02) 주소 */
export function quoteEditPath(quoteNo: string) {
  return `${quoteSheetPath(quoteNo)}/edit`;
}

/** 주문 정보 · 확정(05-3) 주소 */
export function quoteOrderPath(quoteNo: string) {
  return `${quoteSheetPath(quoteNo)}/order`;
}
