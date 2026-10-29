import { CustomerHeader } from '@/components/layout/customer-header';

// 로그인·가입 등 인증 화면 레이아웃. 고객과 운영자가 함께 쓰므로 고객 화면 그룹과 나눈다 (F4-04)
// 헤더는 고객 헤더를 같이 쓴다 (docs/screens.md 2장 고객 헤더 01 ~ 08)
export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <CustomerHeader />
      <main className="mx-auto w-full max-w-content flex-1 px-4 md:px-8">
        {children}
      </main>
    </>
  );
}
