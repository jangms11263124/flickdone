/** 주소의 주문 번호. 깨진 % 시퀀스면 그대로 써서 서버가 "찾을 수 없음"으로 답하게 한다 */
export function decodeOrderNo(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** 주문 확정(05-3)에서 방금 주문하고 왔다는 표시. 07이 읽은 뒤 바로 주소에서 지워 새로고침 · 다시 방문 때는 없다 */
export const ORDER_PLACED_PARAM = 'placed';

/** 07 주문 상세 주소. placed면 주문 직후 확인('주문했어요')을 한 번 보인다 */
export function orderPath(orderNo: string, { placed = false } = {}) {
  const path = `/orders/${encodeURIComponent(orderNo)}`;
  return placed ? `${path}?${ORDER_PLACED_PARAM}=1` : path;
}
