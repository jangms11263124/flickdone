import type { Metadata } from 'next';

export const metadata: Metadata = { title: '견적서' };

// 05 견적서 · DFM 결과 · AI 설명 (F2-02, F2-03, F2-04, F2-06, F2-07). 재질 · 후공정 바꾸기(05-2)는 이 화면 위 대화상자
// 06 검토 중 · 06-2 반려 안내 (F2-09): 견적 상태가 IN_REVIEW · REJECTED일 때 같은 주소에서 보여 준다
export default function QuotePage() {
  return <h1>견적서</h1>;
}
