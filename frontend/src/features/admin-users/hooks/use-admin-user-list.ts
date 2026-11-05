'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { isApiError } from '@/lib/api';
import { fetchAdminUsers, type AdminUserPage } from '../api/admin-users-api';
import { userListQuery, type UserListFilters } from '../utils/user-list-query';

export type UserListState =
  | { status: 'loading' }
  /** forbidden: 관리자 권한이 없다(403). 다시 시도해도 같다 */
  | { status: 'error'; forbidden: boolean }
  | { status: 'ready'; data: AdminUserPage };

/** 조건이 바뀌면 이전 요청을 취소하고 다시 조회한다. 응답은 요청한 조건과 같을 때만 쓴다 */
export function useAdminUserList(filters: UserListFilters) {
  const key = JSON.stringify(userListQuery(filters));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    attempt: number;
    state: UserListState;
  }>();
  const request = useEffectEvent((signal: AbortSignal) =>
    fetchAdminUsers(userListQuery(filters), signal),
  );

  useEffect(() => {
    const controller = new AbortController();
    request(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ key, attempt, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            key,
            attempt,
            state: {
              status: 'error',
              forbidden: isApiError(error) && error.status === 403,
            },
          });
      },
    );
    return () => controller.abort();
  }, [key, attempt]);

  const state: UserListState =
    result?.key === key && result.attempt === attempt
      ? result.state
      : { status: 'loading' };

  return { state, reload: () => setAttempt((value) => value + 1) };
}
