// 고객 화면(02~08) 공통 레이아웃. 고객 헤더는 공통 UI 작업에서 넣는다 (docs/screens.md 2장)
export default function CustomerLayout({ children }: LayoutProps<'/'>) {
  return (
    <main className="mx-auto w-full max-w-content flex-1 px-4 md:px-8">
      {children}
    </main>
  );
}
