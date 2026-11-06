import {
  INVITE_ACCEPTED_REASON,
  PASSWORD_CHANGED_REASON,
  isLoginReason,
  sameSitePath,
  type LoginReason,
} from './login-redirect';

const NOTICE_BY_REASON: Record<LoginReason, string> = {
  review: '견적을 받으려면 로그인이 필요해요.',
  view: '견적을 보려면 로그인이 필요해요.',
};

/**
 * 로그인 화면 위 안내 문구. 로그인 뒤 돌아갈 화면(next)에 맞춰 왜 로그인하는지 알려 준다 (docs/screens.md 5장 1번).
 * 주소만으로 알 수 없는 이유는 reason으로 받는다(loginHref). 로그인이 필요한 화면이 아니면(홈 · 헤더에서 스스로 로그인 등) 안내하지 않는다.
 * 비밀번호 재설정을 마치고 왔으면(loginAfterPasswordChangeHref) 새 비밀번호로 로그인하라고 안내한다.
 * 초대를 수락하고 왔으면(loginAfterInviteAcceptHref) 활성화했다고 알리고 설정한 비밀번호로 로그인하라고 안내한다
 */
export function loginNotice(
  next: string | null,
  reason?: string | null,
): string | null {
  if (reason === PASSWORD_CHANGED_REASON) {
    return '비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.';
  }
  if (reason === INVITE_ACCEPTED_REASON) {
    return '계정을 활성화했어요. 설정한 비밀번호로 로그인해주세요.';
  }
  const path = sameSitePath(next);
  if (path === null) return null;
  if (/^\/quotes\/[^/]+\/order\/?$/.test(path)) {
    return '주문을 확정하려면 로그인이 필요해요.';
  }
  // 02 제작 조건 · 05 견적서는 비회원도 보므로 주소로는 이유를 모른다. 이유 없이 오면(헤더의 로그인) 안내하지 않는다
  if (path.startsWith('/quotes/')) {
    const why = reason ?? null;
    return isLoginReason(why) ? NOTICE_BY_REASON[why] : null;
  }
  if (isUnder(path, '/quotes') || isUnder(path, '/orders')) {
    return '내 주문 · 견적을 보려면 로그인이 필요해요.';
  }
  if (isUnder(path, '/ops') || isUnder(path, '/admin')) {
    return '운영자 계정으로 로그인해주세요.';
  }
  return null;
}

function isUnder(path: string, section: string): boolean {
  return path === section || path.startsWith(`${section}/`);
}
