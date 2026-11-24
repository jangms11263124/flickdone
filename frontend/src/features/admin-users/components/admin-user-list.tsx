'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Pagination } from '@/components/ui/pagination';
import { useSession } from '@/features/auth/hooks/use-session';
import { formatKstDate } from '@/lib/format';
import {
  reinviteAdminUser,
  type AdminUser,
  type AdminUserPage,
  type AdminUserUpdate,
} from '../api/admin-users-api';
import { useAdminUserList } from '../hooks/use-admin-user-list';
import { reinviteFailure } from '../utils/invite-form';
import { canManage, updateNotice } from '../utils/user-update';
import { InviteDialog } from './invite-dialog';
import { UserManageDialog } from './user-manage-dialog';
import {
  USER_ROLE_LABEL,
  USER_ROLES,
  USER_STATUS_DISPLAY,
  USER_STATUSES,
} from '../utils/user-display';
import {
  parseUserListFilters,
  USERS_PATH,
  userListHref,
  type UserListFilters,
} from '../utils/user-list-query';

const COLUMNS = ['이메일', '이름', '역할', '상태', '등록일', '관리'];

type Notice = { tone: 'success' | 'error'; text: string };

/**
 * 관리자 사용자 목록 (F4-04, GET /admin/users). 역할·상태 조건과 쪽은 주소에 두어
 * 새로고침·뒤로 가기에도 유지된다. 초대(91)·역할/상태 변경(92)은 이 화면에 이어서 붙는다.
 * 접근 제어는 admin/users/layout.tsx의 RequireAuth(ADMIN)가 맡는다
 */
export function AdminUserList() {
  const params = useSearchParams();
  const router = useRouter();
  const filters = parseUserListFilters(params);
  const { state, reload } = useAdminUserList(filters);
  const { user: me } = useSession();
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState<AdminUser | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 재발송은 한 번에 하나만 보낸다. 상태 갱신 전에 다시 눌러도 두 번 보내지 않는다
  const [resendingId, setResendingId] = useState<string | null>(null);
  const resending = useRef(false);

  const resend = async (user: AdminUser) => {
    if (resending.current) return;
    resending.current = true;
    setResendingId(user.publicId);
    setNotice(null);
    try {
      await reinviteAdminUser(user.publicId);
      setNotice({
        tone: 'success',
        text: `${user.email}에 초대 메일을 다시 보냈어요. 이전 초대 링크는 쓸 수 없어요.`,
      });
      reload();
    } catch (error) {
      const failure = reinviteFailure(error, user.email);
      setNotice({ tone: 'error', text: failure.message });
      if (failure.outdated) reload();
    } finally {
      resending.current = false;
      setResendingId(null);
    }
  };

  // 조건을 바꾸면 1쪽부터 다시 본다
  const change = (values: Partial<UserListFilters>) =>
    router.replace(userListHref({ ...filters, ...values, page: 1 }), {
      scroll: false,
    });

  return (
    <>
      <PageHeader
        title="사용자 · 역할"
        meta={
          state.status === 'ready'
            ? `조회 결과 ${state.data.total}명`
            : undefined
        }
        actions={
          !(state.status === 'error' && state.forbidden) && (
            <Button
              variant="primary"
              onClick={() => {
                setNotice(null);
                setInviting(true);
              }}
            >
              운영자 초대
            </Button>
          )
        }
      />
      <div className="grid gap-6 p-4 md:p-8">
        <form
          role="search"
          aria-label="사용자 조회 조건"
          onSubmit={(event) => event.preventDefault()}
          className="grid gap-4 rounded-card border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-3"
        >
          <Field label="역할">
            <NativeSelect
              value={filters.role}
              onChange={(event) =>
                change({ role: event.target.value as UserListFilters['role'] })
              }
            >
              <NativeSelectOption value="">전체 역할</NativeSelectOption>
              {USER_ROLES.map((role) => (
                <NativeSelectOption key={role} value={role}>
                  {USER_ROLE_LABEL[role]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="상태">
            <NativeSelect
              value={filters.status}
              onChange={(event) =>
                change({
                  status: event.target.value as UserListFilters['status'],
                })
              }
            >
              <NativeSelectOption value="">전체 상태</NativeSelectOption>
              {USER_STATUSES.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {USER_STATUS_DISPLAY[status].label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </form>
        {notice?.tone === 'error' && (
          <p
            role="alert"
            className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
          >
            {notice.text}
          </p>
        )}
        {notice?.tone === 'success' && (
          <output className="block rounded-field bg-success-bg px-4 py-3 text-label text-success">
            {notice.text}
          </output>
        )}
        <output className="sr-only">
          {state.status === 'loading' ? '사용자 목록을 불러오는 중이에요.' : ''}
        </output>
        {state.status === 'loading' && (
          <p className="py-10 text-center text-muted-foreground">
            사용자 목록을 불러오는 중이에요.
          </p>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            {state.forbidden ? (
              <p>사용자 목록은 관리자만 볼 수 있어요.</p>
            ) : (
              <>
                <p>사용자 목록을 불러오지 못했어요.</p>
                <Button onClick={reload}>다시 시도</Button>
              </>
            )}
          </div>
        )}
        {state.status === 'ready' && (
          <UserResults
            data={state.data}
            filters={filters}
            myPublicId={me?.publicId}
            resendingId={resendingId}
            onResend={resend}
            onManage={(user) => {
              setNotice(null);
              setManaging(user);
            }}
          />
        )}
      </div>
      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onInvited={(user) => {
            setInviting(false);
            setNotice({
              tone: 'success',
              text: `${user.email}에 초대 메일을 보냈어요. 메일이 오지 않으면 목록에서 다시 보내주세요.`,
            });
            reload();
          }}
          onUncertain={reload}
        />
      )}
      {managing && (
        <UserManageDialog
          user={managing}
          onClose={() => setManaging(null)}
          onUpdated={(after: AdminUser, body: AdminUserUpdate) => {
            setManaging(null);
            setNotice({
              tone: 'success',
              text: updateNotice(managing, after, body),
            });
            reload();
          }}
          onOutdated={(message) => {
            setManaging(null);
            setNotice({ tone: 'error', text: message });
            reload();
          }}
          onUncertain={reload}
        />
      )}
    </>
  );
}

function UserResults({
  data,
  filters,
  myPublicId,
  resendingId,
  onResend,
  onManage,
}: Readonly<{
  data: AdminUserPage;
  filters: UserListFilters;
  myPublicId: string | undefined;
  resendingId: string | null;
  onResend: (user: AdminUser) => void;
  onManage: (user: AdminUser) => void;
}>) {
  if (data.items.length === 0) {
    const filtered = Boolean(filters.role || filters.status);
    let emptyText = '아직 사용자가 없어요.';
    if (filters.page > 1 && data.total > 0)
      emptyText = '이 페이지에는 사용자가 없어요.';
    else if (filtered) emptyText = '조건에 맞는 사용자가 없어요.';
    return (
      <div className="grid justify-items-center gap-4 py-10">
        <p>{emptyText}</p>
        {filters.page > 1 && data.total > 0 && (
          <Link href={userListHref(filters, 1)} className={buttonVariants()}>
            첫 페이지
          </Link>
        )}
        {filtered && (
          <Link
            href={USERS_PATH}
            className="text-label underline underline-offset-4"
          >
            조회 조건 초기화
          </Link>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="overflow-x-auto rounded-card border border-border bg-card">
        <table className="w-full text-left text-label whitespace-nowrap">
          <caption className="sr-only">사용자 목록</caption>
          <thead className="border-b border-border bg-secondary text-muted-foreground">
            <tr>
              {COLUMNS.map((label) => (
                <th key={label} scope="col" className="px-4 py-3 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.items.map((user) => {
              const status = USER_STATUS_DISPLAY[user.status];
              return (
                <tr key={user.publicId} className="hover:bg-secondary">
                  <th
                    scope="row"
                    title={user.email}
                    className="max-w-xs truncate px-4 py-4 font-normal"
                  >
                    {user.email}
                  </th>
                  <td
                    title={user.name ?? undefined}
                    className="max-w-xs truncate px-4 py-4"
                  >
                    {user.name ?? (
                      <span className="text-muted-foreground">이름 없음</span>
                    )}
                  </td>
                  <td className="px-4 py-4">{USER_ROLE_LABEL[user.role]}</td>
                  <td className="px-4 py-4">
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </td>
                  <td className="px-4 py-4 tabular-nums">
                    {formatKstDate(user.createdAt)}
                  </td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      {user.status === 'INVITED' && (
                        <Button
                          size="sm"
                          aria-label={`${user.email} 초대 다시 보내기`}
                          loading={resendingId === user.publicId}
                          loadingText="보내는 중"
                          disabled={resendingId !== null}
                          onClick={() => onResend(user)}
                        >
                          다시 보내기
                        </Button>
                      )}
                      {canManage(user, myPublicId) && (
                        <Button
                          size="sm"
                          aria-label={`${user.email} 계정 관리`}
                          onClick={() => onManage(user)}
                        >
                          관리
                        </Button>
                      )}
                      {user.publicId === myPublicId && (
                        <span className="text-muted-foreground">내 계정</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-caption text-muted-foreground">
        탈퇴한 계정은 보이지 않고, 최근에 등록한 순서예요. 등록일은 한국
        시간이에요.
      </p>
      <Pagination
        page={filters.page}
        size={data.size}
        total={data.total}
        hrefFor={(page) => userListHref(filters, page)}
      />
    </>
  );
}
