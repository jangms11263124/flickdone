/**
 * 미술관 목록(작품 둘러보기)에서 눌러 들어온 작품 번호 (5차 QA).
 * 목록에서 고른 작품은 음성을 저절로 틀지 않고, QR로 주소를 바로 연 작품만 저절로 튼다.
 * QR은 페이지를 새로 여는 것이라 이 값이 비어 있고, 목록에서 누르면 화면 안에서만 이동해 값이 남는다.
 * 지우지 않는다: 개발 모드의 효과 두 번 실행과 뒤로 가기로 다시 보일 때도 같은 답이어야 한다
 */
const fromCollection = new Set<number>();

export function markCollectionVisit(number: number) {
  fromCollection.add(number);
}

export function cameFromCollection(number: number): boolean {
  return fromCollection.has(number);
}

/** 시험용: 페이지를 새로 연 것처럼 비운다 */
export function resetCollectionVisits() {
  fromCollection.clear();
}
