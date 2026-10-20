import type { Metadata } from 'next';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: {
    default: 'AI 자동 견적',
    template: '%s | AI 자동 견적',
  },
  description:
    'STL·OBJ 파일을 올리면 AI가 요구사항을 해석하고 3D프린팅 견적을 자동으로 산출하는 주문 서비스',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
