/** 주소의 주문 번호. 깨진 % 시퀀스면 그대로 써서 서버가 "찾을 수 없음"으로 답하게 한다 */
export function decodeOrderNo(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
