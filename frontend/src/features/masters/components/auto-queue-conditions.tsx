/**
 * 자동으로 넘어가는 주문의 조건 (docs/api.md 7·8장, S15P31D110-282).
 * 설정 카드(pricing-sections)와 수정 대화상자(order-setting-dialog)가 함께 쓰는 작은 표시 컴포넌트라 따로 둔다.
 */
export function AutoQueueConditions() {
  return (
    <ul className="list-disc pl-5 text-label text-muted-foreground">
      <li>
        주문 대금 입금을 확인할 때만 적용돼요. 재제작 추가 청구 입금에는
        적용되지 않아요.
      </li>
      <li>
        접수 · 확인 중 상태의 주문이에요. 접수 상태면 확인 중을 거쳐 제작 대기로
        넘어가요.
      </li>
      <li>주문에 검토 표시(예: 희망 납기보다 늦음)가 없어야 해요.</li>
      <li>견적이 운영자 검토를 한 번도 거치지 않은 자동 견적이어야 해요.</li>
    </ul>
  );
}
