import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AcceptInvite } from '@/features/auth/components/accept-invite';

// 메일 링크 주소에 초대 token이 있다. 사이트 기본(strict-origin-when-cross-origin)은 같은 출처 요청(API · 정적 파일)에
// 주소 전체를 Referer로 보내 접근 기록에 token이 남으므로, 이 화면만 Referer를 보내지 않는다 (비밀번호 재설정과 같음)
export const metadata: Metadata = {
  title: '초대 수락',
  referrer: 'no-referrer',
};

// 초대 수락 (P0, docs/screens.md 3장). 운영자가 초대 메일의 링크로 들어와 비밀번호를 정한다.
// 메일 링크의 ?token=을 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다. 배치는 비밀번호 재설정과 같다
export default function AcceptInvitePage() {
  return (
    <div className="flex flex-1 flex-col py-8 md:justify-center md:pt-12 md:pb-32">
      <Suspense>
        <AcceptInvite />
      </Suspense>
    </div>
  );
}
