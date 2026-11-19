import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginForm } from '@/features/auth/components/login-form';

// 운영자 · 관리자만 쓰는 화면이라 검색에 나오지 않게 한다
export const metadata: Metadata = {
  title: '관리자 로그인',
  robots: { index: false, follow: false },
};

// 관리자 로그인 (F4-04). 운영자 · 관리자 계정만 받고, 로그인하면 돌아갈 주소(?next=)나 09 견적 검토로 보낸다.
// 돌아갈 주소를 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다 (고객 로그인과 같음)
export default function BackofficeLoginPage() {
  return (
    <div className="py-8 md:py-12">
      <Suspense>
        <LoginForm audience="backoffice" />
      </Suspense>
    </div>
  );
}
