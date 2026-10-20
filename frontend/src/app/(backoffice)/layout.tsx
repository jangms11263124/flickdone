// 백오피스 화면(09~13) 공통 레이아웃. 역할별 사이드바는 백오피스 레이아웃 작업에서 넣는다 (docs/screens.md 2장)
export default function BackofficeLayout({ children }: LayoutProps<'/'>) {
  return <main className="w-full flex-1 px-4 md:px-8">{children}</main>;
}
