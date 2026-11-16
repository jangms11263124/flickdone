import type { Metadata } from 'next';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';

export const metadata: Metadata = { title: '번호로 작품 찾기' };

// 작품 번호 말하기 · 입력 (S15P31D110-313). 전시장 단말에 띄워 두는 화면이라 미술관 메뉴 · 바닥글을 숨긴다(MuseumShell)
export default function ExhibitGuidePage() {
  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 md:px-8"
    >
      <ExhibitGuide kiosk />
    </main>
  );
}
