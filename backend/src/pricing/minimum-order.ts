/**
 * 최소 주문 금액 판단. 정책 값(`PRICING.minimum_order_krw`)과 부족 금액은 모두 부가세 포함 합계 기준이다
 * (4차 QA 7번 · S15P31D110-393). 견적 미리보기·견적 상세·주문 생성이 같은 기준을 쓰도록 이 함수 하나로 계산한다.
 */
export function minimumOrder(minimumKrw: number, totalWithVat: number) {
  return {
    minimumOrderMet: totalWithVat >= minimumKrw,
    shortfallKrw: Math.max(0, minimumKrw - totalWithVat),
  };
}
