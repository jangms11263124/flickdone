import type { Metadata } from 'next';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';
import { ThemeSelect } from '@/features/theme/theme-select';
import { THEME_ENABLED } from '@/features/theme/theme-config';

export const metadata: Metadata = { title: '작품 안내' };

// 작품 번호 음성 안내 (S15P31D110-313). 로그인 없이 누구나 쓰는 단독 화면이라 고객 헤더 묶음 밖에 둔다
export default function ExhibitsPage() {
  return (
    <main className="flex-1 px-4">
      {THEME_ENABLED && (
        <div className="mx-auto flex max-w-xl justify-end pt-4">
          <ThemeSelect />
        </div>
      )}
      <ExhibitGuide />
    </main>
  );
}
