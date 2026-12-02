/**
 * 07 제목 아래: 제목이 말하지 않은 한 줄(입금 기한 · 예상 발송일 등).
 * 입금 계좌는 이 줄 아래가 아니라 진행 상황처럼 따로 둔 카드(OrderDepositCard)에 둔다 (QA 99)
 */
export function OrderStatusSummary({
  textId,
  text,
}: Readonly<{
  /** 제목이 설명으로 잇는 한 줄의 id(주문 직후 제목으로 포커스를 옮기면 이 줄까지 읽는다) */
  textId?: string;
  text: string | null;
}>) {
  if (!text) return null;
  return (
    <p id={textId} className="text-title">
      {text}
    </p>
  );
}
