import {
  ORDER_STATUSES,
  orderStatusDisplay,
  type OrderStatus,
} from '@/components/status/status-display';
import { cn } from '@/lib/utils';

type HeadlineTone = { dot: string; text: string };

// 07 제목의 상태 색. 고객 화면의 다른 곳(08 목록 등)은 '할 일 · 문제만 색' 규칙을 그대로 두고,
// 고객이 가장 오래 보는 07 제목에서만 진행 중도 파란 점으로 보인다(글자는 그대로라 색만으로 구분하지 않는다)
const PROGRESS: HeadlineTone = {
  dot: 'bg-primary ring-4 ring-primary/25',
  text: '',
};
// 명세에 없는 상태('상태 확인 중')는 진행 중으로 보이지 않게 흐린 점
const UNKNOWN: HeadlineTone = { dot: 'bg-muted-foreground', text: '' };
const TONES: Partial<Record<OrderStatus, HeadlineTone>> = {
  SHIPPED: { dot: 'bg-success', text: '' },
  CANCELLED: { dot: 'bg-muted-foreground', text: 'text-muted-foreground' },
  REJECTED: { dot: 'bg-danger', text: 'text-danger' },
};

export function orderHeadlineTone(status: OrderStatus): HeadlineTone {
  if (!ORDER_STATUSES.includes(status)) return UNKNOWN;
  // 'constructor' 같은 객체 기본 속성 이름을 상태로 잘못 찾지 않게 자기 키만 본다
  return (Object.hasOwn(TONES, status) && TONES[status]) || PROGRESS;
}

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
  const tone = orderHeadlineTone(status);
  return (
    <h1
      data-status={status}
      className={cn('flex items-center gap-3 text-page', className)}
    >
      <span
        aria-hidden="true"
        // ring(4px)이 제목 왼쪽 선 밖으로 나가지 않게 그만큼 띄운다
        className={cn('ml-1 size-3 shrink-0 rounded-full', tone.dot)}
      />
      <span className={tone.text || undefined}>
        <span className="sr-only">주문 상태 </span>
        {orderStatusDisplay(status).label}
      </span>
    </h1>
  );
}
