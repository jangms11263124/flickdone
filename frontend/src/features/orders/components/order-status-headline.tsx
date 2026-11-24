'use client';

import { useEffect, useRef } from 'react';
import { CircleCheck } from 'lucide-react';
import { orderStatusTone } from '@/components/status/order-status-tone';
import {
  orderStatusDisplay,
  type OrderStatus,
} from '@/components/status/status-display';
import { cn } from '@/lib/utils';

/**
 * 07 주문 상세의 제목: 지금 상황을 고객의 말로 가장 크게 보인다('입금을 기다려요' · '만들고 있어요' …, orderHeadlineText).
 * 운영 상태 이름(접수 · 제작 대기 …)은 아래 진행 상황 타임라인이 보인다. 명세에 없는 상태면 text가 null이라 '상태 확인 중'.
 * placed: 주문 확정에서 방금 주문하고 처음 왔을 때만 초록 체크와 '주문했어요'로 바꿔 주문이 끝났음을 알린다.
 * 화면을 옮기면 화면 읽기 프로그램은 탭 제목('주문 상세')만 읽어, 이때 제목으로 포커스를 옮겨 '주문했어요'와 아래 한 줄(describedBy)을 읽게 한다
 * (스크립트로만 옮기는 읽기 시작 자리라 포커스 선을 두지 않는다, docs/ui-rules.md 10.1)
 */
export function OrderStatusHeadline({
  status,
  text,
  placed = false,
  attention = false,
  describedBy,
  className,
}: Readonly<{
  status: OrderStatus;
  text: string | null;
  placed?: boolean;
  /** 고객이 서둘러 할 일이 있다(입금 기한 지남). 점을 노랑으로 (docs/ui-rules.md 5.1 고객이 할 일은 노랑) */
  attention?: boolean;
  describedBy?: string;
  className?: string;
}>) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (placed) ref.current?.focus();
  }, [placed]);
  // 점 색은 진행 타임라인의 '현재' 점과 같다(order-status-tone.ts)
  const tone = orderStatusTone(status);
  return (
    <h1
      ref={ref}
      data-status={status}
      tabIndex={placed ? -1 : undefined}
      aria-describedby={describedBy}
      // 긴 제목이 휴대폰에서 두 줄이 되어도 점 · 체크는 첫 줄 가운데에 둔다
      className={cn(
        'flex items-start gap-3 text-page text-balance outline-none',
        className,
      )}
    >
      {placed ? (
        // 속이 찬 초록 원에 바탕색 체크(글자색을 바탕색으로 두어 선이 원을 파낸 것처럼 보인다)
        <CircleCheck
          aria-hidden="true"
          // 32px 글자 한 줄(줄 높이 1.35 = 약 43px)의 가운데
          className="mt-1.5 size-8 shrink-0 fill-success text-background"
        />
      ) : (
        <span
          aria-hidden="true"
          // ring(4px)이 제목 왼쪽 선 밖으로 나가지 않게 그만큼 띄운다
          className={cn(
            'mt-4 ml-1 size-3 shrink-0 rounded-full',
            attention ? 'bg-warning ring-4 ring-warning/25' : tone.dot,
            !attention && tone.ring,
          )}
        />
      )}
      <span className={placed ? undefined : tone.text || undefined}>
        {placed ? '주문했어요' : (text ?? orderStatusDisplay(status).label)}
      </span>
    </h1>
  );
}
