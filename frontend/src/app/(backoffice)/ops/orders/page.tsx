import type { Metadata } from 'next';

export const metadata: Metadata = { title: '주문 관리' };

// 10 주문 관리 · 상태 변경 · 재제작 · 결제 · 환불 (F4-03, F3-04)
export default function OpsOrdersPage() {
  return <h1>주문 관리</h1>;
}
