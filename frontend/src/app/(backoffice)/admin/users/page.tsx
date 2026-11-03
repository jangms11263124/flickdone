import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '사용자 · 역할' };

// 사용자 · 역할 관리 · 운영자 초대 (F4-04, docs/screens.md 3장). 화면은 S15P31D110-90 ~ 92
export default function UsersPage() {
  return <PageHeader title="사용자 · 역할" />;
}
