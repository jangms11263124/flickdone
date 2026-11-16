import { MuseumShell } from '@/features/exhibits/components/museum-shell';

// 번호로 찾기는 전시장 단말에 띄워 두는 화면이라 고대비 버튼만 제공한다.
export default function ExhibitsLayout({ children }: LayoutProps<'/exhibits'>) {
  return <MuseumShell kiosk>{children}</MuseumShell>;
}
