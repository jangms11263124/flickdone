import { sameSitePath, type LoginReason } from './login-redirect';

const REVIEW: LoginReason = 'review';

/**
 * 로그인 화면 위 안내 문구. 로그인 뒤 돌아갈 화면(next)에 맞춰 왜 로그인하는지 알려 준다 (docs/screens.md 5장 1번).
 * 주소만으로 알 수 없는 이유는 reason으로 받는다(loginHref). 로그인이 필요한 화면이 아니면(홈에서 스스로 로그인 등) 안내하지 않는다
 */
export function loginNotice(
  next: string | null,
  reason?: string | null,
): string | null {
  const path = sameSitePath(next);
  if (path === null) return null;
  // 비회원이 받은 견적이 운영자 검토 대상이면 견적 받기에서 로그인으로 온다 (docs/api.md 5장 finalize)
  if (reason === REVIEW) {
    return '운영자 확인이 필요한 견적이라 로그인이 필요해요.';
  }
  if (/^\/quotes\/[^/]+\/order\/?$/.test(path)) {
    return '주문을 확정하려면 로그인이 필요해요.';
  }
  if (path.startsWith('/quotes/')) {
    return '견적을 보려면 로그인이 필요해요.';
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
