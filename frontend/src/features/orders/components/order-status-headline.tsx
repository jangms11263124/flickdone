import { orderStatusTone } from '@/components/status/order-status-tone';
import {
  orderStatusDisplay,
  type OrderStatus,
} from '@/components/status/status-display';
import { cn } from '@/lib/utils';

/**
 * 07 주문 상세의 제목: 주문 상태를 가장 크게 보인다(제작 중 · 출고 · 반려 …).
 * 화면 읽기 프로그램에는 '주문 상태 제작 중'으로 읽혀 제목 목록에서도 상태를 찾는다
 */
export function OrderStatusHeadline({
  status,
  className,
}: {
  status: OrderStatus;
  className?: string;
}) {
  // 점 색은 진행 타임라인의 '현재' 점과 같다(order-status-tone.ts)
  const tone = orderStatusTone(status);
  return (
    <h1
      data-status={status}
      className={cn('flex items-center gap-3 text-page', className)}
    >
      <span
        aria-hidden="true"
        // ring(4px)이 제목 왼쪽 선 밖으로 나가지 않게 그만큼 띄운다
        className={cn('ml-1 size-3 shrink-0 rounded-full', tone.dot, tone.ring)}
      />
      <span className={tone.text || undefined}>
        <span className="sr-only">주문 상태 </span>
        {orderStatusDisplay(status).label}
      </span>
    </h1>
  );
}
