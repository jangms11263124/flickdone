'use client';

import { useRef, useState, type RefObject } from 'react';
import { focusOutcomeOnClose } from '@/lib/focus';
import type { MoneyRecordFailure } from '../utils/money-record-error';

export type MoneyRecordOutcome = { tone: 'success' | 'info'; text: string };

/**
 * 결제 카드의 입금 확인 · 환불 완료 기록이 같이 쓰는 대화상자 열림 · 처리 결과 상태.
 * 성공하면 결과를 알리고 닫은 뒤 다시 받게 하고(onChanged), 실패는 화면이 서버와 달랐으면 다시 받고,
 * 다시 눌러도 같은 결과인 실패는 닫고 이유를 카드에 보인다.
 */
export function useMoneyRecordOutcome(onChanged: () => void) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<MoneyRecordOutcome | null>(null);
  // 처리에 성공하면 연 버튼이 사라지므로, 대화상자가 닫힐 때 포커스를 이 결과 안내로 옮긴다 (ui-rules 10.2)
  const outcomeRef = useRef<HTMLOutputElement>(null);

  const succeed = (text: string) => {
    setOutcome({ tone: 'success', text });
    setOpen(false);
    onChanged();
  };
  const fail = (failure: MoneyRecordFailure) => {
    if (failure.outdated) onChanged();
    if (failure.closeDialog) {
      setOutcome({ tone: 'info', text: failure.message });
      setOpen(false);
    }
  };
  const focusOutcome = (event: Event) =>
    focusOutcomeOnClose(event, outcomeRef.current);

  return {
    open,
    setOpen,
    outcome,
    setOutcome,
    outcomeRef,
    succeed,
    fail,
    focusOutcome,
  };
}

/**
 * 처리 결과 안내(입금 확인 · 환불 완료 기록 · 주문 처리). 화면 읽기 프로그램이 읽도록 status(output)이고,
 * 처리하면 연 버튼이 사라지는 곳이 많아 대화상자가 닫히면 포커스를 받는다(tabIndex -1)
 */
export function OpsOutcomeNotice({
  outcome,
  outcomeRef,
}: Readonly<{
  outcome: { text: string } | null;
  outcomeRef: RefObject<HTMLOutputElement | null>;
}>) {
  if (!outcome) return null;
  return (
    <output
      ref={outcomeRef}
      tabIndex={-1}
      className="block rounded-card bg-secondary px-3 py-2.5 text-label"
    >
      {outcome.text}
    </output>
  );
}
