import type { Metadata } from 'next';
import { QuoteSteps } from '@/features/quotes/components/quote-steps';

export const metadata: Metadata = { title: '주문 정보 · 확정' };

// 05-3 주문 정보 · 확정 (F3-02): 제조성 경고 확인 · 받는 분 · 동의 후 주문 확정. 로그인 필요
export default function QuoteOrderPage() {
  return (
    <>
      <QuoteSteps current="order" />
      <h1>주문 정보 · 확정</h1>
    </>
  );
}
