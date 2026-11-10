import { CustomerHeader } from '@/components/layout/customer-header';

// 로그인·가입 등 인증 화면 레이아웃. 고객과 운영자가 함께 쓰므로 고객 화면 그룹과 나눈다 (F4-04)
// 헤더는 고객 헤더를 같이 쓴다 (docs/screens.md 2장 고객 헤더 01 ~ 08)
export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return (
    <>
      <CustomerHeader />
      {/* 짧은 화면(초대 수락)이 남은 높이를 채워 카드를 세로 가운데에 둘 수 있게 flex로 둔다.
          로그인 · 가입 · 비밀번호 재설정은 같은 위쪽 자리에서 시작한다(docs/ui-rules.md 3.16) */}
      <main className="mx-auto flex w-full max-w-content flex-1 flex-col px-4 md:px-8">
        {children}
      </main>
    </>
  );
}
