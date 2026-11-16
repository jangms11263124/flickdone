import type { Metadata } from 'next';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';
import { ThemeToggle } from '@/features/theme/theme-toggle';

export const metadata: Metadata = { title: '작품 안내' };

// 작품 번호 음성 안내 (S15P31D110-313). 로그인 없이 누구나 쓰는 단독 화면이라 고객 헤더 묶음 밖에 둔다
export default function ExhibitsPage() {
  return (
    <main id="main-content" className="mx-auto w-full max-w-xl flex-1 px-4">
      <div className="flex justify-end pt-4">
        <ThemeToggle />
      </div>
      <ExhibitGuide />
    </main>
  );
}
