import type { Metadata } from 'next';
import { QuoteEdit } from '@/features/quotes/components/quote-edit';

export const metadata: Metadata = { title: '제작 조건' };

// 02 모델 준비 · 제작 조건 (F1-06, F2-01, F1-04는 P1). /quote/new에서 견적을 만들고 이 주소로 온다
// AI 해석 · 되물음(F1-03, F1-05)은 별도 작업. 재질 · 후공정 바꾸기(05-2)는 견적서의 대화상자
export default function QuoteEditPage() {
  // 단계 표시와 제목은 QuoteEdit이 01 첫 화면과 같은 자리에 둔다 (Impeccable critique: 01 → 02 방향 유지)
  return <QuoteEdit />;
}
