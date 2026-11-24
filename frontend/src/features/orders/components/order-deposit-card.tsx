import { useId } from 'react';
import { formatBusinessDays, formatDate } from '@/lib/format-date';
import { DepositAccountBox } from './deposit-account';

/** 입금 계좌 카드를 보일 입금. 주문 대금(결제 전)이거나 재제작 추가 결제 */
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
export function depositNote(deposit: SummaryDeposit) {
  if (deposit.kind === 'remake') {
    return deposit.dueDate
      ? `입금이 확인되면 다시 만들어요. ${formatDate(deposit.dueDate)}쯤 보내드려요`
      : '입금이 확인되면 다시 만들어요';
  }
  // 고객 화면에서 주문 취소를 뺐다(QA 98). 기한이 지나도 받는다는 것만 알린다
  if (deposit.overdue) return '기한이 지났지만 지금 입금해도 확인해드려요';
  return deposit.leadTimeBusinessDays === null
    ? '입금이 확인되면 제작을 시작해요'
    : `입금이 확인되면 제작을 시작해요. ${formatBusinessDays(deposit.leadTimeBusinessDays)}쯤 걸려요`;
}

/**
 * 07 입금 계좌 카드 (QA 99): 진행 상황 카드처럼 제목이 있는 카드로 따로 둔다.
 * 입금이 고객의 유일한 할 일이라 휴대폰에서도 진행 상황보다 앞(왼쪽 칸 맨 위)에 둔다.
 * 은행 · 예금주 · 계좌번호와 '복사'는 05-3 결제 안내와 같은 상자다(docs/ui-rules.md 3.9).
 * 상자 아래 줄은 제목 아래에 있던 '11월 16일 (월)까지 52,580원을 입금해주세요'(text)다(QA 후속 2026-11-13).
 * 그 문장이 아직 없으면(예상 납기를 받는 중 등) 입금하면 무엇이 일어나는지(depositNote)를 대신 둔다
 */
export function OrderDepositCard({
  deposit,
  text,
  textId,
}: Readonly<{
  deposit: SummaryDeposit;
  /** 제목 아래 한 줄이던 입금 안내 문장 */
  text: string | null;
  /** 제목(h1)이 설명으로 잇는 id. 주문 직후 제목으로 포커스를 옮기면 이 문장까지 읽는다 */
  textId?: string;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        입금 계좌
      </h2>
      {/* 카드 → 계좌 상자 두 겹. 입금 안내 문장은 상자 밖 카드에 둔다 (QA 후속 2026-11-13) */}
      <div className="grid gap-3 text-label">
        <DepositAccountBox onCard />
        {text ? (
          <p id={textId} className="text-body font-semibold">
            {text}
          </p>
        ) : (
          <p className="text-muted-foreground">{depositNote(deposit)}</p>
        )}
      </div>
    </section>
  );
}
