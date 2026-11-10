import { formatBusinessDays } from '@/lib/format-date';
import { DepositAccountBox } from './deposit-account';

/**
 * 07 제목 아래: 제목이 말하지 않은 한 줄과, 결제 전이면 입금 계좌.
 * 입금이 고객의 유일한 할 일이라 휴대폰에서도 타임라인 · 품목 아래가 아니라 첫 화면에 둔다.
 * 결제 전에는 입금한 날부터 만들기 시작해 예상 납기 날짜(주문일 기준)가 맞지 않아, 날짜 대신 제작 기간만 알린다
 */
export function OrderStatusSummary({
  textId,
  text,
  askPayment,
  leadTimeBusinessDays = null,
}: {
  /** 제목이 설명으로 잇는 한 줄의 id(주문 직후 제목으로 포커스를 옮기면 이 줄까지 읽는다) */
  textId?: string;
  text: string | null;
  askPayment: boolean;
  leadTimeBusinessDays?: number | null;
}) {
  if (!text && !askPayment) return null;
  return (
    <div className="grid gap-3">
      {text && (
        <p id={textId} className="text-title">
          {text}
        </p>
      )}
      {askPayment && (
        <div className="grid max-w-md gap-2 rounded-card bg-secondary p-3 text-label">
          <DepositAccountBox />
          <p className="text-muted-foreground">
            입금이 확인되면 제작을 시작해요
            {leadTimeBusinessDays !== null &&
              `. ${formatBusinessDays(leadTimeBusinessDays)}쯤 걸려요`}
          </p>
        </div>
      )}
    </div>
  );
}
