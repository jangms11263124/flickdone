import type { Metadata } from 'next';
import { ExhibitGuide } from '@/features/exhibits/components/exhibit-guide';

export const metadata: Metadata = { title: '작품 안내' };

// 작품 번호 음성 안내 (S15P31D110-313). 로그인 없이 누구나 쓴다
export default function ExhibitsPage() {
  return <ExhibitGuide />;
}
