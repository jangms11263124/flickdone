'use client';

import { useId } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * 06 검토 중을 보던 고객에게 운영자 승인 · 조정 신호가 와서 05 견적서로 저절로 바뀌었을 때 띄우는 알림 카드.
 * 고객이 손대지 않았는데 화면이 바뀐 까닭을 알린다(docs/ui-rules.md 5.8). 02 '다 만들었어요' 카드(GenDoneNotice)와 같은 모양이고,
 * 좁은 화면은 05 아래 바 바로 위에 떠서 내용을 밀지 않고, 넓은 화면은 금액 카드 안 주문 버튼 위에 둔다(inline, 카드 안 상자라 테두리 없이 옅은 바탕, docs/ui-rules.md 3.2).
 * 화면 읽기 프로그램에는 05 알림 영역이 같은 말을 읽으므로 여기서는 되풀이하지 않는다
 */
export function ReviewDoneNotice({
  onDismiss,
  inline = false,
}: Readonly<{
  onDismiss: () => void;
  /** 금액 카드 안에 둔다 (아래 바가 없는 넓은 화면) */
  inline?: boolean;
}>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        'flex items-start gap-3 rounded-card p-3 pl-4',
        inline
          ? 'bg-secondary'
          : // 아래 바는 본문 폭이라 오른쪽 끝을 본문(버튼) 끝에 맞춘다
            'absolute right-0 bottom-full mb-3 w-full max-w-sm border border-border bg-card shadow-lg',
      )}
    >
      <Check
        aria-hidden="true"
        className="mt-0.5 size-5 shrink-0 text-primary"
      />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <h2 id={titleId} className="text-label font-semibold text-balance">
          운영자 확인이 끝났어요
        </h2>
        <p className="text-caption text-muted-foreground">
          견적을 확인하고 주문해주세요
        </p>
      </div>
      <Button
        variant="quiet"
        size="icon"
        aria-label="알림 닫기"
        onClick={onDismiss}
        className="-mr-1 shrink-0"
      >
        <X aria-hidden="true" />
      </Button>
    </section>
  );
}
