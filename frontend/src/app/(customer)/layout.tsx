import { CustomerHeader } from '@/components/layout/customer-header';
import { MAIN_CONTENT_ID } from '@/components/layout/main-content-id';
import { SkipLink } from '@/components/layout/skip-link';

// 고객 화면(02~08) 공통 레이아웃. 본문 바로가기 · 고객 헤더를 둔다 (docs/screens.md 2장, docs/ui-rules.md 10.6)
export default function CustomerLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <SkipLink />
      <CustomerHeader />
      {/* 바로가기로 포커스를 받는 읽기 시작 자리라 포커스 선을 두지 않는다 (docs/ui-rules.md 10.1) */}
      <main
        id={MAIN_CONTENT_ID}
        className="mx-auto w-full max-w-content flex-1 px-4 outline-none md:px-8"
      >
        {children}
      </main>
    </>
  );
}
