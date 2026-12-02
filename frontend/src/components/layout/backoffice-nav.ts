import type { UserRole } from '@/features/auth/types/session';

type StaffRole = Exclude<UserRole, 'CUSTOMER'>;

/**
 * 백오피스 사이드바 메뉴 (Figma 백오피스 Sidebar, docs/screens.md 2장).
 * 정책 조회는 운영자·관리자, 사용자 관리는 관리자만 본다 (docs/api.md 9장).
 * 정책 수정은 ADMIN 전용이며 조회 화면의 접근 권한과 구분한다
 * matches: 이 메뉴로 강조할 주소. 11은 재질 · 후공정(/backoffice/admin/masters)과 단가 정책(/backoffice/admin/pricing-policies)이 한 메뉴다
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
        href: '/backoffice/ops/reviews',
        matches: ['/backoffice/ops/reviews'],
      },
      {
        key: 'orders',
        label: '주문 관리',
        href: '/backoffice/ops/orders',
        matches: ['/backoffice/ops/orders'],
      },
      {
        key: 'dashboard',
        label: '주문 현황',
        href: '/backoffice/ops/dashboard',
        matches: ['/backoffice/ops/dashboard'],
      },
      {
        key: 'exhibits',
        label: '작품 음성 안내',
        href: '/backoffice/ops/exhibits',
        matches: ['/backoffice/ops/exhibits'],
      },
    ],
  },
  {
    key: 'admin',
    label: '관리',
    roles: ['OPERATOR', 'ADMIN'],
    items: [
      {
        key: 'masters',
        label: '재질 · 후공정 · 단가',
        href: '/backoffice/admin/masters',
        matches: [
          '/backoffice/admin/masters',
          '/backoffice/admin/pricing-policies',
        ],
      },
      {
        key: 'review-rules',
        label: '검토 조건',
        href: '/backoffice/admin/review-rules',
        matches: ['/backoffice/admin/review-rules'],
      },
      {
        key: 'users',
        label: '사용자 · 역할',
        roles: ['ADMIN'],
        href: '/backoffice/admin/users',
        matches: ['/backoffice/admin/users'],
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
    roles?: readonly StaffRole[];
  }[];
}[];

type BackofficeNavDefinition = (typeof BACKOFFICE_NAV)[number];
export type BackofficeNavItem = BackofficeNavDefinition['items'][number];
export type BackofficeNavGroup = Omit<BackofficeNavDefinition, 'items'> & {
  items: readonly BackofficeNavItem[];
};

/** 계정 영역의 역할 이름. 상태 코드가 아니라 한글로 보인다 (Figma Sidebar 계정 영역) */
export const ROLE_LABEL: Record<StaffRole, string> = {
  OPERATOR: '운영자',
  ADMIN: '관리자',
};

/**
 * 이 역할이 보는 메뉴 그룹. 세션 복원 전·비회원·고객에게는 메뉴를 노출하지 않는다.
 * 직접 주소 접근은 백오피스·사용자 관리 레이아웃의 RequireAuth가 별도로 확인한다
 */
export function backofficeNavFor(
  role: UserRole | null | undefined,
): BackofficeNavGroup[] {
  if (!role) return [];
  return BACKOFFICE_NAV.filter((group) =>
    (group.roles as readonly UserRole[]).includes(role),
  ).map((group) => ({
    ...group,
    items: group.items.filter(
      (item) =>
        !('roles' in item) ||
        (item.roles as readonly UserRole[]).includes(role),
    ),
  }));
}

/**
 * 메뉴의 aria-current. 메뉴 주소 그 화면이면 page, 그 메뉴에 속한 다른 화면이면 true (고객 헤더 navAriaCurrent와 같은 규칙).
 * `/backoffice/ops/reviewsx`처럼 앞부분만 같은 주소는 속하지 않는다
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
