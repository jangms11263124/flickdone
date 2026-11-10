import type { Metadata } from 'next';
import { QuoteSheet } from '@/features/quotes/components/quote-sheet';

export const metadata: Metadata = { title: '견적서' };

// 05 견적서 · DFM 결과 (F2-02, F2-03, F2-07)와 재질 · 후공정 바꾸기(05-2) 대화상자. DFM 설명이 AI 문구로 바뀌면 변경 신호로 받는다(F2-04)
// 06 검토 중 · 06-2 반려 안내 (F2-09): 견적 상태가 IN_REVIEW · REJECTED일 때 같은 주소에서 보여 준다
// 단계 표시(03 견적 확인)는 견적 상태에 따라 QuoteSheet가 넣는다
export default function QuotePage() {
  return <QuoteSheet />;
}
