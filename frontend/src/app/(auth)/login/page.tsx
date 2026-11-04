import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginForm } from '@/features/auth/components/login-form';

export const metadata: Metadata = { title: '로그인' };

// 01 로그인 (F3-01, F4-04). 돌아갈 주소(?next=)를 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다
export default function LoginPage() {
  return (
    <div className="py-8 md:py-12">
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
