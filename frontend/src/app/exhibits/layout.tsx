import { MuseumShell } from '@/features/exhibits/components/museum-shell';

export default function MuseumLayout({ children }: LayoutProps<'/exhibits'>) {
  return <MuseumShell>{children}</MuseumShell>;
}
