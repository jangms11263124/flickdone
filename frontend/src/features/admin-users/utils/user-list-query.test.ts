import { describe, expect, it } from 'vitest';
import {
  parseUserListFilters,
  USER_PAGE_SIZE,
  userListHref,
  userListQuery,
} from './user-list-query';

const parse = (search: string) =>
  parseUserListFilters(new URLSearchParams(search));

describe('사용자 목록 조건', () => {
  it('주소가 비어 있으면 전체 역할·전체 상태의 1쪽이다', () => {
    expect(parse('')).toEqual({ role: '', status: '', page: 1 });
  });

  it('주소의 역할·상태·쪽을 읽는다', () => {
    expect(parse('role=OPERATOR&status=INVITED&page=3')).toEqual({
      role: 'OPERATOR',
      status: 'INVITED',
      page: 3,
    });
  });

  it('알 수 없는 값과 잘못된 쪽 번호는 기본으로 되돌린다', () => {
    expect(parse('role=ROOT&status=active&page=0')).toEqual({
      role: '',
      status: '',
      page: 1,
    });
    for (const page of ['-2', '1.5', 'abc', '1234567'])
      expect(parse(`page=${page}`).page).toBe(1);
  });

  it('API 쿼리는 비운 조건을 빼고 쪽과 크기를 항상 보낸다', () => {
    expect(userListQuery({ role: '', status: 'ACTIVE', page: 2 })).toEqual({
      role: undefined,
      status: 'ACTIVE',
      page: 2,
      size: USER_PAGE_SIZE,
    });
  });
});

describe('사용자 목록 주소', () => {
  it('기본 조건은 주소에 쓰지 않는다', () => {
    expect(userListHref({ role: '', status: '', page: 1 })).toBe(
      '/backoffice/admin/users',
    );
  });

  it('조건과 2쪽 이후만 주소에 쓰고 쪽을 바꿔도 조건을 유지한다', () => {
    const filters = { role: 'ADMIN', status: 'DISABLED', page: 1 } as const;
    expect(userListHref(filters)).toBe(
      '/backoffice/admin/users?role=ADMIN&status=DISABLED',
    );
    expect(userListHref(filters, 4)).toBe(
      '/backoffice/admin/users?role=ADMIN&status=DISABLED&page=4',
    );
  });
});
