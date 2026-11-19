import type { Metadata } from 'next';
import { ExhibitAdmin } from '@/features/exhibits/components/exhibit-admin';

export const metadata: Metadata = { title: '작품 음성 안내' };

// 작품 등록·음성 올리기 (S15P31D110-313). 접근 제어는 backoffice/(console)/layout.tsx의 RequireAuth(OPERATOR · ADMIN)
export default function OpsExhibitsPage() {
  return <ExhibitAdmin />;
}
