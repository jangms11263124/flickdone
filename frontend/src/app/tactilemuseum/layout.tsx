import { MuseumShell } from '@/features/exhibits/components/museum-shell';

export default function MuseumLayout({
  children,
}: LayoutProps<'/tactilemuseum'>) {
  return <MuseumShell>{children}</MuseumShell>;
}
