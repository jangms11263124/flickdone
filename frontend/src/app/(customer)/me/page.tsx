import type { Metadata } from 'next';
import { MyAccount } from '@/features/account/components/my-account';

export const metadata: Metadata = { title: '내 정보' };

// 내 정보 · 탈퇴 (docs/screens.md 3장, P1)
export default function MePage() {
  return <MyAccount />;
}
