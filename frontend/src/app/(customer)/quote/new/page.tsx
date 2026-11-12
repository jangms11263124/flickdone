import type { Metadata } from 'next';
import { FreshOnReturn } from '@/components/layout/fresh-on-return';
import { QuoteStart } from '@/features/quotes/components/quote-start';

export const metadata: Metadata = { title: '모델 준비' };

// 02 모델 준비 · 빈 상태 (F1-01, F1-06). 파일을 올리면 견적을 만들고 /quotes/[quoteNo]/edit로 넘어간다
// 고객 로그인 필요: 비회원 견적은 P1 (docs/screens.md 5장 1번, quote/layout.tsx)
// 홈 등으로 갔다가 '견적 받기'로 다시 오면 올리던 모델 · 글 없이 처음부터 시작한다
export default function QuoteNewPage() {
  return (
    <FreshOnReturn>
      <QuoteStart />
    </FreshOnReturn>
  );
}
