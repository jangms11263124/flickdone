import type { UserRole } from '@/features/auth/types/session';

type StaffRole = Exclude<UserRole, 'CUSTOMER'>;

/**
 * 백오피스 사이드바 메뉴 (Figma 백오피스 Sidebar, docs/screens.md 2장).
 * 관리 그룹은 관리자만 본다. 운영자는 정책 화면 메뉴가 없다(정의서 3장: 재질 · 후공정 · 단가 · 검토 조건 · 사용자 역할은 ADMIN)
 * matches: 이 메뉴로 강조할 주소. 11은 재질 · 후공정(/admin/masters)과 단가 정책(/admin/pricing-policies)이 한 메뉴다
 */
export const BACKOFFICE_NAV = [
  {
    key: 'work',
    label: '업무',
    roles: ['OPERATOR', 'ADMIN'],
    items: [
      {
        key: 'reviews',
        label: '견적 검토',
        href: '/ops/reviews',
        matches: ['/ops/reviews'],
      },
      {
        key: 'orders',
        label: '주문 관리',
        href: '/ops/orders',
        matches: ['/ops/orders'],
      },
      {
        key: 'dashboard',
        label: '주문 현황',
        href: '/ops/dashboard',
        matches: ['/ops/dashboard'],
      },
    ],
  },
  {
    key: 'admin',
    label: '관리',
    roles: ['ADMIN'],
    items: [
      {
        key: 'masters',
        label: '재질 · 후공정 · 단가',
        href: '/admin/masters',
        matches: ['/admin/masters', '/admin/pricing-policies'],
      },
      {
        key: 'review-rules',
        label: '검토 조건',
        href: '/admin/review-rules',
        matches: ['/admin/review-rules'],
      },
      {
        key: 'users',
        label: '사용자 · 역할',
        href: '/admin/users',
        matches: ['/admin/users'],
      },
    ],
  },
] as const satisfies readonly {
  key: string;
  label: string;
  roles: readonly StaffRole[];
  items: readonly {
    key: string;
    label: string;
    href: string;
    matches: readonly string[];
  }[];
}[];

export type BackofficeNavGroup = (typeof BACKOFFICE_NAV)[number];
export type BackofficeNavItem = BackofficeNavGroup['items'][number];

/** 계정 영역의 역할 이름. 상태 코드가 아니라 한글로 보인다 (Figma Sidebar 계정 영역) */
export const ROLE_LABEL: Record<StaffRole, string> = {
  OPERATOR: '운영자',
  ADMIN: '관리자',
};

/**
 * 이 역할이 보는 메뉴 그룹. 로그인 상태를 되살리기 전(role 없음)이면 업무 그룹만 둔다.
 * 고객은 백오피스에 들어오지 않고(S15P31D110-55 RequireAuth), 들어와도 메뉴가 없다
 */
export function backofficeNavFor(
  role: UserRole | null | undefined,
): BackofficeNavGroup[] {
  return BACKOFFICE_NAV.filter((group) =>
    (group.roles as readonly UserRole[]).includes(role ?? 'OPERATOR'),
  );
}

/**
 * 메뉴의 aria-current. 메뉴 주소 그 화면이면 page, 그 메뉴에 속한 다른 화면이면 true (고객 헤더 navAriaCurrent와 같은 규칙).
 * `/ops/reviewsx`처럼 앞부분만 같은 주소는 속하지 않는다
 */
export function backofficeNavCurrent(
  item: BackofficeNavItem,
  pathname: string,
): 'page' | 'true' | undefined {
  if (pathname === item.href) return 'page';
  const inside = item.matches.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
  return inside ? 'true' : undefined;
}
