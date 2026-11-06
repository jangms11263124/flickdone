'use client';

import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { AcceptInviteForm } from './accept-invite-form';
import { InviteLinkInvalid } from './invite-link-invalid';

/**
 * 초대 수락 (`/accept-invite`). 초대 메일 링크의 token으로 비밀번호를 정한다. token이 없으면 쓸 수 없는 링크로 안내한다.
 * 링크마다 처음 상태로 그리도록 token을 key로 둔다
 */
export function AcceptInvite() {
  const token = useSearchParams().get('token');
  const titleRef = useRef<HTMLHeadingElement>(null);
  return token ? (
    <AcceptInviteForm key={token} token={token} />
  ) : (
    <InviteLinkInvalid titleRef={titleRef} />
  );
}
