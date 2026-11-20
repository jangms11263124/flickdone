import { RequireAuth } from '@/features/auth/components/require-auth';

/**
 * 마스터 모드 설정은 ADMIN 전용 (docs/api.md 14.3). 시연 때 보이는 백오피스라 사이드바 메뉴에 두지 않고
 * 주소(/backoffice/mastermode)로만 들어온다 (2026-11-20 사용자 결정)
 */
export default function MasterModeLayout({
  children,
}: LayoutProps<'/backoffice/mastermode'>) {
  return <RequireAuth roles={['ADMIN']}>{children}</RequireAuth>;
}
