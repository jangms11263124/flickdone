import { RequireAuth } from '@/features/auth/components/require-auth';

/** 사용자 조회·초대·역할 변경은 모두 ADMIN 전용 (docs/api.md 9장) */
export default function UsersLayout({
  children,
}: LayoutProps<'/backoffice/admin/users'>) {
  return <RequireAuth roles={['ADMIN']}>{children}</RequireAuth>;
}
