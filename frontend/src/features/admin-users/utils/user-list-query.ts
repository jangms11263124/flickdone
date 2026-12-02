import type { AdminUserListQuery } from '../api/admin-users-api';
import { USER_ROLES, USER_STATUSES } from './user-display';

export const USER_PAGE_SIZE = 20;
export const USERS_PATH = '/backoffice/admin/users';

export type UserListFilters = {
  role: NonNullable<AdminUserListQuery['role']> | '';
  status: NonNullable<AdminUserListQuery['status']> | '';
  page: number;
};

function pick<T extends string>(value: string | null, values: readonly T[]) {
  return values.find((item) => item === value) ?? '';
}

/** 주소의 조건. 알 수 없는 값은 "전체"로, 쪽 번호는 1 이상의 정수로 되돌린다 */
export function parseUserListFilters(
  params: Pick<URLSearchParams, 'get'>,
): UserListFilters {
  const page = params.get('page') ?? '';
  return {
    role: pick(params.get('role'), USER_ROLES),
    status: pick(params.get('status'), USER_STATUSES),
    page: /^\d{1,6}$/.test(page) ? Math.max(1, Number(page)) : 1,
  };
}

export function userListQuery(filters: UserListFilters): AdminUserListQuery {
  return {
    role: filters.role || undefined,
    status: filters.status || undefined,
    page: filters.page,
    size: USER_PAGE_SIZE,
  };
}

/** 그 조건·쪽의 주소. 기본값(전체, 1쪽)은 주소에 쓰지 않는다 */
export function userListHref(
  filters: UserListFilters,
  page = filters.page,
): string {
  const params = new URLSearchParams();
  if (filters.role) params.set('role', filters.role);
  if (filters.status) params.set('status', filters.status);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `${USERS_PATH}?${search}` : USERS_PATH;
}
