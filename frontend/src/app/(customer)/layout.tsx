import { CustomerHeader } from '@/components/layout/customer-header';

// 고객 화면(02~08) 공통 레이아웃. 고객 헤더를 둔다 (docs/screens.md 2장)
export default function CustomerLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <CustomerHeader />
      <main className="mx-auto w-full max-w-content flex-1 px-4 md:px-8">
        {children}
      </main>
    </>
  );
}
