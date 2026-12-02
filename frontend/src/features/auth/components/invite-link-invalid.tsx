import type { RefObject } from 'react';
import { MailX } from 'lucide-react';
import { BACKOFFICE_LOGIN_PATH } from '../utils/login-redirect';
import { AuthNotice } from './auth-notice';

/**
 * 초대 링크를 쓸 수 없을 때의 안내: 무효 · 만료(7일) · 이미 씀 · 초대 대기가 아닌 계정 · token 없음 (docs/api.md 2장).
 * 스스로 초대를 다시 받을 방법은 없다(관리자가 다시 보내야 한다). 이미 수락한 사람이 링크를 다시 연 경우가 흔해서
 * 할 일 버튼은 로그인으로 둔다
 */
export function InviteLinkInvalid({
  titleRef,
}: Readonly<{ titleRef: RefObject<HTMLHeadingElement | null> }>) {
  return (
    <AuthNotice
      titleRef={titleRef}
      icon={MailX}
      title="초대 링크를 쓸 수 없어요"
      description="이미 비밀번호를 정했다면 로그인해주세요. 아니면 관리자에게 초대 메일을 다시 보내 달라고 요청해주세요"
      action={{ href: BACKOFFICE_LOGIN_PATH, label: '로그인하기' }}
      backToLogin={false}
    />
  );
}
