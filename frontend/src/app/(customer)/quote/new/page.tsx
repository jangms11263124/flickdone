import type { Metadata } from 'next';
import { QuoteStart } from '@/features/quotes/components/quote-start';

export const metadata: Metadata = { title: '모델 준비' };

// 02 모델 준비 · 빈 상태 (F1-01, F1-06). 파일을 올리면 견적을 만들고 /quotes/[quoteNo]/edit로 넘어간다
// 고객 로그인 필요: 비회원 견적은 P1 (docs/screens.md 5장 1번, quote/layout.tsx)
export default function QuoteNewPage() {
  return <QuoteStart />;
}
