import type { Metadata } from 'next';
import { QuoteEdit } from '@/features/quotes/components/quote-edit';
import { QuoteSteps } from '@/features/quotes/components/quote-steps';

export const metadata: Metadata = { title: '제작 조건' };

// 02 파일 올리기 · 제작 조건 (F1-06, F2-01, F1-04는 P1). /quote/new에서 견적을 만들고 이 주소로 온다
// AI 해석 · 되물음(F1-03, F1-05)은 별도 작업. 재질 · 후공정 바꾸기(05-2)는 견적서의 대화상자
export default function QuoteEditPage() {
  return (
    <>
      <QuoteSteps current="conditions" />
      <QuoteEdit />
    </>
  );
}
