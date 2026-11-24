'use client';

import { useEffect, useRef, useState } from 'react';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { depositAccount, depositAccountText } from '../utils/deposit-account';

// '복사했어요'를 잠깐 보인 뒤 '복사'로 되돌린다
const COPIED_MS = 2000;

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * 입금 계좌와 청구 금액 (S15P31D110-295, docs/screens.md 5장 99번 · docs/ui-rules.md 3.9).
 * 은행 · 예금주 · 계좌번호를 한 덩어리로 묶고 옆에 '복사'를 둔다. 복사하는 글(은행 + 번호)과 묶음이 같다.
 * 옅은 바탕(bg-secondary) 상자 안에 놓는 모양이다. 05-3 결제 안내와 07 결제 카드(결제 전)에 둔다.
 * 계좌는 depositAccount() 한 곳에서 읽는다
 */
export function DepositAccountBox({
  amount,
  onCard = false,
}: Readonly<{
  amount?: number;
  /**
   * 카드 바로 안에 놓는다(07 입금 계좌 카드). 옅은 바탕 상자로 한 겹만 둔다.
   * 기본은 옅은 바탕 상자 안에 놓는 모양이라 한 단계 진한 상자(bg-card)다 (QA 후속 2026-11-13: 07은 상자 세 겹 → 두 겹)
   */
  onCard?: boolean;
}>) {
  const account = depositAccount();
  const [copy, setCopy] = useState<CopyState>('idle');
  const numberRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 클립보드가 끝나기 전에 화면을 떠나면(주문 확정 → 07) 상태 · 타이머를 건드리지 않는다
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      globalThis.clearTimeout(timer.current);
    };
  }, []);

  const copyAccount = async () => {
    globalThis.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(depositAccountText(account));
      if (!mounted.current) return;
      setCopy('copied');
      timer.current = globalThis.setTimeout(() => setCopy('idle'), COPIED_MS);
    } catch {
      if (!mounted.current) return;
      // 클립보드를 쓸 수 없으면(권한 거절 · 보안 연결 아님) 번호를 골라 두어 바로 직접 복사할 수 있게 한다
      setCopy('failed');
      const number = numberRef.current;
      const selection = globalThis.getSelection();
      if (number && selection) selection.selectAllChildren(number);
    }
  };

  return (
    <div className="grid gap-2">
      <div
        className={cn(
          'grid gap-2 rounded-card px-3 py-2.5 text-label',
          onCard ? 'bg-secondary' : 'bg-card',
        )}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <p className="grid min-w-0 gap-0.5">
            <span className="text-muted-foreground">
              {account.bank} · 예금주 {account.holder}
            </span>
            {/* 앞뒤 공백: 화면 읽기에서 예금주 이름과 번호가 한 낱말로 붙지 않게 */}
            <span className="sr-only"> 계좌번호 </span>
            <span
              ref={numberRef}
              className="font-mono text-body font-semibold tabular-nums [overflow-wrap:anywhere] select-all"
            >
              {account.accountNumber}
            </span>
          </p>
          {/* 입금하러 가기 전 휴대폰에서 가장 많이 누르는 버튼이라 카드 안 보조 버튼(sm 36px)보다 크게, 보이는 높이 44px (-327) */}
          <Button
            variant="soft"
            onClick={copyAccount}
            className="min-h-11 px-4 py-2 max-md:px-4"
          >
            <span className="sr-only">계좌번호</span>{' '}
            {copy === 'copied' ? '복사했어요' : '복사'}
          </Button>
        </div>
        {amount !== undefined && (
          <p className="flex items-baseline justify-between gap-3 border-t border-border pt-2">
            <span className="text-muted-foreground">청구 금액</span>
            <Money amount={amount} className="font-semibold" />
          </p>
        )}
      </div>
      {/* 버튼 글이 바뀌어도 화면 읽기 프로그램은 다시 읽지 않아 알림 영역으로 알린다 (docs/ui-rules.md 10.4) */}
      <output className="sr-only">
        {copy === 'copied' ? '계좌번호를 복사했어요' : ''}
      </output>
      {copy === 'failed' && (
        <p role="alert" className="text-caption text-danger">
          복사하지 못했어요. 계좌번호를 직접 복사해주세요.
        </p>
      )}
    </div>
  );
}
