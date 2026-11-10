import { DepositAccountBox } from './deposit-account';

/**
 * 07 제목 아래: 지금 무슨 일이 일어나고 있는지 한 줄과, 결제 전이면 입금 계좌.
 * 입금이 고객의 유일한 할 일이라 휴대폰에서도 타임라인 · 품목 아래가 아니라 첫 화면에 둔다
 */
export function OrderStatusSummary({
  text,
  askPayment,
}: {
  text: string | null;
  askPayment: boolean;
}) {
  if (!text && !askPayment) return null;
  return (
    <div className="grid gap-3">
      {text && <p className="text-title">{text}</p>}
      {askPayment && (
        <div className="grid max-w-md gap-2 rounded-card bg-secondary p-3 text-label">
          <DepositAccountBox />
          <p className="text-muted-foreground">
            입금이 확인되면 제작을 시작해요
          </p>
        </div>
      )}
    </div>
  );
}
