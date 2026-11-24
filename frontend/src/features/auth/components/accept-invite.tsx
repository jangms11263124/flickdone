'use client';

import { useRef } from 'react';
import { useLinkToken } from '../hooks/use-link-token';
import { AcceptInviteForm } from './accept-invite-form';
import { InviteLinkInvalid } from './invite-link-invalid';

/**
 * 초대 수락 (`/accept-invite`). 초대 메일 링크의 token으로 비밀번호를 정한다. token이 없으면 쓸 수 없는 링크로 안내한다.
 * token은 주소창 · 방문 기록에 남지 않게 처음 읽을 때 주소에서 빼고 이 탭에 둔다(useLinkToken). 새로고침해도 같은 화면이다.
 * 링크마다 처음 상태로 그리도록 token을 key로 둔다
 */
export function AcceptInvite() {
  const { token } = useLinkToken('accept-invite');
  const titleRef = useRef<HTMLHeadingElement>(null);
  // 이 탭에 둔 token을 읽기 전(서버 · 첫 그리기)에는 비워 둔다. 새로고침한 화면이 '쓸 수 없는 링크'로 잠깐 보이지 않게
  if (token === undefined) return null;
  return token ? (
    <AcceptInviteForm key={token} token={token} />
  ) : (
    <InviteLinkInvalid titleRef={titleRef} />
  );
}
