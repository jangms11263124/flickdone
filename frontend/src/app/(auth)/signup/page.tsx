import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SignupForm } from '@/features/auth/components/signup-form';

export const metadata: Metadata = { title: '회원가입' };

// 01-2 회원가입 (F3-01). 돌아갈 주소(?next=)를 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다
export default function SignupPage() {
  return (
    <div className="py-8 md:py-12">
      <Suspense>
        <SignupForm />
      </Suspense>
    </div>
  );
}
