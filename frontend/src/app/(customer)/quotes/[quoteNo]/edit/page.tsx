import type { Metadata } from 'next';

export const metadata: Metadata = { title: '제작 조건' };

// 02 파일 올리기 · 제작 조건 (AI 해석 · 되물음) (F1-01, F1-02, F1-03, F1-05, F1-06, F2-01)
// 파일을 처음 올리면 /quote/new에서 견적을 만들고 이 주소로 온다. 재질 · 후공정 바꾸기(05-2)는 대화상자
export default function QuoteEditPage() {
  return <h1>제작 조건</h1>;
}
