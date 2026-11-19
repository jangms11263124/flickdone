import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PasswordReset } from '@/features/auth/components/password-reset';

// 메일 링크 주소에 재설정 token이 있어 Referer를 보내지 않는다(고객 재설정 화면과 같음).
// 운영자 · 관리자만 쓰는 화면이라 검색에 나오지 않게 한다
export const metadata: Metadata = {
  title: '비밀번호 찾기',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

// 관리자 쪽 비밀번호 재설정. 관리자 로그인의 '비밀번호 찾기'와 운영자 · 관리자 계정의 재설정 메일 링크
// (`/backoffice/password-reset?token=…`)가 여기로 온다. 바꾸면 관리자 로그인으로 보낸다.
// 메일 링크의 ?token=을 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다
export default function BackofficePasswordResetPage() {
  return (
    <div className="py-8 md:py-12">
      <Suspense>
        <PasswordReset audience="backoffice" />
      </Suspense>
    </div>
  );
}
