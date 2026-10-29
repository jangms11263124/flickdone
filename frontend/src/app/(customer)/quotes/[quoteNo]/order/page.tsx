import type { Metadata } from 'next';
import { QuoteOrder } from '@/features/quotes/components/quote-order';

export const metadata: Metadata = { title: '주문 정보 · 확정' };

// 05-3 주문 정보 · 확정 (F3-02): 제작 경고 확인 · 동의 후 주문 확정. 받는 분 · 배송은 P1 (docs/screens.md 4장)
// 단계 표시(04 주문 확정)는 견적 상태에 따라 QuoteOrder가 넣는다
export default function QuoteOrderPage() {
  return <QuoteOrder />;
}
