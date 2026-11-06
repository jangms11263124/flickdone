import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AdminUserList } from '@/features/admin-users/components/admin-user-list';

export const metadata: Metadata = { title: '사용자 · 역할' };

// 사용자 · 역할 관리 · 운영자 초대 (F4-04, docs/screens.md 3장). 목록은 S15P31D110-90, 초대·역할 변경은 91 · 92.
// 접근 제어는 layout.tsx의 RequireAuth(ADMIN)가 맡는다
export default function UsersPage() {
  return (
    <Suspense>
      <AdminUserList />
    </Suspense>
  );
}
