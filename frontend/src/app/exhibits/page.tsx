import type { Metadata } from 'next';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';

export const metadata: Metadata = { title: '번호로 작품 찾기' };

// 전시장 단말용 번호·음성 안내. 고대비 버튼만 제공하는 레이아웃에서 표시한다.
export default function ExhibitsPage() {
  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 md:px-8"
    >
      <ExhibitGuide kiosk />
    </main>
  );
}
