import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PasswordReset } from '@/features/auth/components/password-reset';

// 메일 링크 주소에 재설정 token이 있다. 사이트 기본(strict-origin-when-cross-origin)은 같은 출처 요청(API · 정적 파일)에
// 주소 전체를 Referer로 보내 접근 기록에 token이 남으므로, 이 화면만 Referer를 보내지 않는다
export const metadata: Metadata = {
  title: '비밀번호 찾기',
  referrer: 'no-referrer',
};

// 비밀번호 재설정 (P1, docs/screens.md 3장). 메일 링크의 ?token=을 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다.
// 로그인에서 '비밀번호 찾기'로 왔을 때 카드가 튀지 않게 로그인 · 가입과 같은 위쪽 여백에서 시작한다 (docs/ui-rules.md 3.15)
export default function PasswordResetPage() {
  return (
    <div className="py-8 md:py-12">
      <Suspense>
        <PasswordReset />
      </Suspense>
    </div>
  );
}
