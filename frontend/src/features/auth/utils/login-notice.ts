import {
  INVITE_ACCEPTED_REASON,
  PASSWORD_CHANGED_REASON,
  sameSitePath,
} from './login-redirect';

type AuthMode = 'login' | 'signup';

/**
 * 로그인 · 가입 화면 위 안내 문구. 로그인 뒤 돌아갈 화면(next)에 맞춰 왜 로그인하는지 알려 준다 (docs/screens.md 5장 1번).
 * 주소만으로 알 수 없는 이유는 reason으로 받는다(loginHref). 로그인이 필요한 화면이 아니면(홈 · 헤더에서 스스로 로그인 등) 안내하지 않는다.
 * 비회원이 만들던 견적(주문 정보 · 검토 대상)에서 왔으면 로그인 · 가입하면 그 견적이 계정으로 옮겨진다(startSession → POST /guest-session/claim).
 * 그래서 '필요해요' 대신 이어서 할 수 있다고 알린다. 가입 화면은 이 경우에만 안내한다(새 계정이라 다른 이유는 맞지 않는다, docs/ui-rules.md 3.16).
 * 비밀번호 재설정을 마치고 왔으면(loginAfterPasswordChangeHref) 새 비밀번호로 로그인하라고 안내한다.
 * 초대를 수락하고 왔으면(loginAfterInviteAcceptHref) 활성화했다고 알리고 설정한 비밀번호로 로그인하라고 안내한다
 */
export function loginNotice(
  next: string | null,
  reason?: string | null,
  mode: AuthMode = 'login',
): string | null {
  // 비밀번호 변경 · 초대 수락은 돌아갈 곳보다 먼저 알린다(로그인 화면만)
  if (mode === 'login' && reason === PASSWORD_CHANGED_REASON) {
    return '비밀번호를 바꿨어요. 새 비밀번호로 로그인해주세요.';
  }
  if (mode === 'login' && reason === INVITE_ACCEPTED_REASON) {
    return '계정을 활성화했어요. 설정한 비밀번호로 로그인해주세요.';
  }
  const path = sameSitePath(next);
  if (path === null) return null;
  const guestQuote = guestQuoteNotice(path, reason);
  if (guestQuote) {
    return `${mode === 'login' ? '로그인하면' : '가입하면'} ${guestQuote}`;
  }
  if (mode === 'signup') return null;
  // 02 제작 조건 · 05 견적서는 비회원도 보므로 주소로는 이유를 모른다. 이유 없이 오면(헤더의 로그인) 안내하지 않는다
  if (path.startsWith('/quotes/')) {
    return reason === 'view' ? '견적을 보려면 로그인이 필요해요.' : null;
  }
  if (isUnder(path, '/quotes') || isUnder(path, '/orders')) {
    return '내 주문 · 견적을 보려면 로그인이 필요해요.';
  }
  if (isUnder(path, '/ops') || isUnder(path, '/admin')) {
    return '운영자 계정으로 로그인해주세요.';
  }
  return null;
}

/** 비회원이 만들던 견적에서 온 경우의 뒷말('로그인하면' · '가입하면' 뒤에 붙인다). 아니면 null */
function guestQuoteNotice(
  path: string,
  reason: string | null | undefined,
): string | null {
  if (/^\/quotes\/[^/]+\/order\/?$/.test(path)) {
    return '이 견적으로 바로 주문할 수 있어요.';
  }
  if (path.startsWith('/quotes/') && reason === 'review') {
    return '만들던 견적을 그대로 이어서 받을 수 있어요.';
  }
  return null;
}

function isUnder(path: string, section: string): boolean {
  return path === section || path.startsWith(`${section}/`);
}
