import { formatBusinessDays, formatDate } from '@/lib/format-date';
import { depositAccount } from '../utils/deposit-account';
import { DepositAccountBox } from './deposit-account';

/** 제목 아래 계좌 상자를 보일 입금. 주문 대금(결제 전)이거나 재제작 추가 결제 */
export type SummaryDeposit =
  | {
      kind: 'order';
      /** 입금 기한이 지났다. 지나도 자동 취소는 없어 계좌는 그대로 둔다 */
      overdue: boolean;
      leadTimeBusinessDays: number | null;
    }
  | {
      kind: 'remake';
      /** 다시 만든 물건을 보낼 새 예상 날짜(remakeCharge.dueDate) */
      dueDate: string | null;
    };

/** 계좌 상자 아래 한 줄: 입금하면 무엇이 일어나는지 */
function depositNote(deposit: SummaryDeposit) {
  if (deposit.kind === 'remake') {
    return deposit.dueDate
      ? `입금이 확인되면 다시 만들어요. ${formatDate(deposit.dueDate)}쯤 보내드려요`
      : '입금이 확인되면 다시 만들어요';
  }
  if (deposit.overdue) {
    return '지금 입금해도 확인해드려요. 필요 없으면 주문을 취소해주세요';
  }
  return deposit.leadTimeBusinessDays === null
    ? '입금이 확인되면 제작을 시작해요'
    : `입금이 확인되면 제작을 시작해요. ${formatBusinessDays(deposit.leadTimeBusinessDays)}쯤 걸려요`;
}

/**
 * 넓은 화면(lg 이상)의 입금 계좌: 상자 · 복사 버튼 없이 글 한 줄. 아래 카드들과 폭이 어긋나는 상자를 두지 않고,
 * 컴퓨터에서는 번호를 한 번에 골라(select-all) 붙여 넣으면 된다 (S15P31D110-348)
 */
function DepositAccountLine() {
  const account = depositAccount();
  return (
    <p className="text-body">
      <span className="text-muted-foreground">입금 계좌 </span>
      {account.bank}{' '}
      <span className="font-mono font-semibold tabular-nums select-all">
        {account.accountNumber}
      </span>
      <span className="text-muted-foreground"> · 예금주 {account.holder}</span>
    </p>
  );
}

/**
 * 07 제목 아래: 제목이 말하지 않은 한 줄과, 입금할 돈이 있으면 입금 계좌.
 * 입금이 고객의 유일한 할 일이라 휴대폰에서도 타임라인 · 품목 아래가 아니라 첫 화면에 둔다.
 * 휴대폰 · 태블릿(lg 미만)은 엄지로 누르는 복사 버튼이 있는 상자, 넓은 화면은 글 한 줄(DepositAccountLine).
 * 결제 전에는 입금한 날부터 만들기 시작해 예상 납기 날짜(주문일 기준)가 맞지 않아, 날짜 대신 제작 기간만 알린다
 */
export function OrderStatusSummary({
  textId,
  text,
  deposit = null,
}: {
  /** 제목이 설명으로 잇는 한 줄의 id(주문 직후 제목으로 포커스를 옮기면 이 줄까지 읽는다) */
  textId?: string;
  text: string | null;
  deposit?: SummaryDeposit | null;
}) {
  if (!text && !deposit) return null;
  return (
    <div className="grid gap-3">
      {text && (
        <p id={textId} className="text-title">
          {text}
        </p>
      )}
      {deposit && (
        <>
          <div className="grid max-w-md gap-2 rounded-card bg-secondary p-3 text-label lg:hidden">
            <DepositAccountBox />
            <p className="text-muted-foreground">{depositNote(deposit)}</p>
          </div>
          <div className="hidden gap-1 lg:grid">
            <DepositAccountLine />
            <p className="text-label text-muted-foreground">
              {depositNote(deposit)}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
