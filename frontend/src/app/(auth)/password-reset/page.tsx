import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PasswordReset } from '@/features/auth/components/password-reset';

// 메일 링크 주소에 재설정 token이 있다. 사이트 기본(strict-origin-when-cross-origin)은 같은 출처 요청(API · 정적 파일)에
// 주소 전체를 Referer로 보내 접근 기록에 token이 남으므로, 이 화면만 Referer를 보내지 않는다
export const metadata: Metadata = {
  title: '비밀번호 재설정',
  referrer: 'no-referrer',
};

// 비밀번호 재설정 (P1, docs/screens.md 3장). 메일 링크의 ?token=을 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다.
// 카드가 짧아 큰 화면(md 이상)에서는 남은 높이의 가운데보다 조금 위(아래 여백을 더 줌)에 둔다. 휴대폰은 위에서 시작한다
// (키보드가 올라올 때 흔들리지 않게, docs/screens.md 5장 66번)
export default function PasswordResetPage() {
  return (
    <div className="flex flex-1 flex-col py-8 md:justify-center md:pt-12 md:pb-32">
      <Suspense>
        <PasswordReset />
      </Suspense>
    </div>
  );
}
