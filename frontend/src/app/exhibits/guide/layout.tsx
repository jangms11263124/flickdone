import { MuseumShell } from '@/features/exhibits/components/museum-shell';

// 번호로 찾기는 전시장 단말에 띄워 두는 화면이라 미술관 로고 · 메뉴 · 바닥글을 숨긴다
export default function GuideLayout({
  children,
}: LayoutProps<'/exhibits/guide'>) {
  return <MuseumShell kiosk>{children}</MuseumShell>;
}
