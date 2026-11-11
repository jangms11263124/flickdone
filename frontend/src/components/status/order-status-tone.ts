import { ORDER_STATUSES, type OrderStatus } from './status-display';

/**
 * 고객 화면에서 주문 상태를 점으로 보일 때의 색.
 * dot: 점, ring: 현재 상태를 짚는 같은 색 고리, text: 상태 이름 글자, accent: 옆에 붙는 작은 글('현재')
 */
export type OrderStatusTone = {
  dot: string;
  ring: string;
  text: string;
  accent: string;
};

// 진행 중은 파란 점. 07 제목과 진행 타임라인의 '현재' 점이 같은 색을 쓴다 (S15P31D110-326).
// 글자는 그대로라 색만으로 구분하지 않는다
const PROGRESS: OrderStatusTone = {
  dot: 'bg-primary',
  ring: 'ring-4 ring-primary/25',
  text: '',
  accent: 'text-primary',
};
// 명세에 없는 상태('상태 확인 중')는 진행 중으로 보이지 않게 흐린 점
const UNKNOWN: OrderStatusTone = {
  dot: 'bg-muted-foreground',
  ring: '',
  text: '',
  accent: 'text-muted-foreground',
};
const TONES: Partial<Record<OrderStatus, OrderStatusTone>> = {
  SHIPPED: {
    dot: 'bg-success',
    ring: 'ring-4 ring-success/25',
    text: '',
    accent: 'text-success',
  },
  CANCELLED: {
    dot: 'bg-muted-foreground',
    ring: '',
    text: 'text-muted-foreground',
    accent: 'text-muted-foreground',
  },
  REJECTED: {
    dot: 'bg-danger',
    ring: 'ring-4 ring-danger/25',
    text: 'text-danger',
    accent: 'text-danger',
  },
};

/** 주문 상태의 점 색: 진행 중 파랑 · 출고 초록 · 취소 회색 · 반려 빨강 (07 제목 · 진행 타임라인 '현재') */
export function orderStatusTone(status: OrderStatus): OrderStatusTone {
  if (!ORDER_STATUSES.includes(status)) return UNKNOWN;
  // 'constructor' 같은 객체 기본 속성 이름을 상태로 잘못 찾지 않게 자기 키만 본다
  return (Object.hasOwn(TONES, status) && TONES[status]) || PROGRESS;
}
