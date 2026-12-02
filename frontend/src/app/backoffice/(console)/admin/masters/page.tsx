import type { Metadata } from 'next';
import { MastersScreen } from '@/features/masters/components/masters-screen';

export const metadata: Metadata = { title: '재질 · 후공정 · 장비' };

// 11 재질 · 후공정 마스터 (F4-02, S15P31D110-76). 조회는 OPERATOR·ADMIN, 수정은 ADMIN만이며
// 접근 제어는 backoffice/(console)/layout.tsx가, 편집 제한은 화면(MastersScreen)이 맡는다
export default function MastersPage() {
  return <MastersScreen />;
}
