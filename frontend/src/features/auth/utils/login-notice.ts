// 경로만 나누려고 쓰는 가상의 출처. 실제 이동 주소 검사는 safeNextPath가 한다
const SAME_SITE = 'https://same-site.invalid';

/**
 * 로그인 화면 위 안내 문구. 로그인 뒤 돌아갈 화면(next)에 맞춰 왜 로그인하는지 알려 준다 (docs/screens.md 5장 1번).
 * 로그인이 필요한 화면이 아니면(홈에서 스스로 로그인 등) 안내하지 않는다
 */
export function loginNotice(next: string | null): string | null {
  const path = pathOf(next);
  if (path === null) return null;
  if (path === '/quote/new') {
    return '견적을 받으려면 로그인이 필요해요. 로그인하면 파일 올리기 화면으로 이어져요.';
  }
  if (/^\/quotes\/[^/]+\/order\/?$/.test(path)) {
    return '주문을 확정하려면 로그인이 필요해요. 로그인하면 주문 정보 화면으로 이어져요.';
  }
  if (path.startsWith('/quotes/')) {
    return '견적을 보려면 로그인이 필요해요. 로그인하면 보던 견적으로 이어져요.';
  }
  if (isUnder(path, '/quotes') || isUnder(path, '/orders')) {
    return '내 주문 · 견적을 보려면 로그인이 필요해요.';
  }
  if (isUnder(path, '/ops') || isUnder(path, '/admin')) {
    return '운영자 계정으로 로그인해 주세요.';
  }
  return null;
}

function pathOf(next: string | null): string | null {
  if (!next) return null;
  try {
    const url = new URL(next, SAME_SITE);
    return url.origin === SAME_SITE ? url.pathname : null;
  } catch {
    return null;
  }
}

function isUnder(path: string, section: string): boolean {
  return path === section || path.startsWith(`${section}/`);
}
