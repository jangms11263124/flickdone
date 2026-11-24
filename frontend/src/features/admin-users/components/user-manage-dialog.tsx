'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import {
  updateAdminUser,
  type AdminUser,
  type AdminUserUpdate,
} from '../api/admin-users-api';
import { USER_ROLE_LABEL, USER_STATUS_DISPLAY } from '../utils/user-display';
import {
  buildUpdateRequest,
  initialUpdateForm,
  STAFF_ROLES,
  statusChoices,
  updateFailure,
  type StaffRole,
  type UpdateFailure,
  type UserUpdateForm,
} from '../utils/user-update';

type Props = {
  user: AdminUser;
  onClose: () => void;
  /** 바뀌었다(200). 목록을 다시 불러오고 결과를 알려야 한다 */
  onUpdated: (after: AdminUser, body: AdminUserUpdate) => void;
  /** 화면과 서버 상태가 달라졌다. 대화상자를 닫고 목록을 다시 불러와야 한다 */
  onOutdated: (message: string) => void;
  /** 서버에 닿았는지 알 수 없어 바뀌었을 수 있다. 목록을 다시 불러와야 한다 */
  onUncertain: () => void;
};

function statusHint(user: AdminUser, status: AdminUser['status']) {
  if (status === 'DISABLED' && user.status !== 'DISABLED')
    return '비활성화하면 이 계정은 바로 로그아웃되고 다시 로그인할 수 없어요.';
  if (status === 'ACTIVE' && user.status === 'DISABLED')
    return '다시 활성화해요. 비밀번호를 설정한 적이 없는 초대 계정은 초대 대기로 돌아가요.';
  return undefined;
}

/**
 * 직원 계정의 역할(운영자 ↔ 관리자)·상태(사용 중 ↔ 비활성) 변경 (PATCH /admin/users/{userId}).
 * 바뀐 값만 보낸다. 요청 중에는 닫히지 않고 다시 제출되지 않는다. 닫으면 입력은 사라진다
 */
export function UserManageDialog({
  user,
  onClose,
  onUpdated,
  onOutdated,
  onUncertain,
}: Readonly<Props>) {
  const [form, setForm] = useState<UserUpdateForm>(() =>
    initialUpdateForm(user),
  );
  const [failure, setFailure] = useState<UpdateFailure | null>(null);
  const [pending, setPending] = useState(false);
  // 상태 갱신 전에 한 번 더 눌러도 두 번 보내지 않는다
  const sending = useRef(false);
  const body = buildUpdateRequest(user, form);

  const edit = (values: Partial<UserUpdateForm>) => {
    setForm((current) => ({ ...current, ...values }));
    setFailure(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending.current || !body) return;
    sending.current = true;
    setPending(true);
    setFailure(null);
    try {
      onUpdated(await updateAdminUser(user.publicId, body), body);
    } catch (error) {
      const result = updateFailure(error, user.email);
      if (result.outdated) onOutdated(result.message);
      else setFailure(result);
      if (result.uncertain) onUncertain();
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  const disabling = body?.status === 'DISABLED';
  const hint = statusHint(user, form.status);

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>계정 관리</DialogTitle>
          <DialogDescription>
            {user.email}
            {user.name ? ` · ${user.name}` : ''}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-4 py-4">
            <Field
              label="역할"
              description={
                body?.role && user.status !== 'INVITED'
                  ? '역할을 바꾸면 이 계정은 바로 로그아웃돼요.'
                  : undefined
              }
            >
              <NativeSelect
                value={form.role}
                disabled={pending}
                onChange={(event) =>
                  edit({ role: event.target.value as StaffRole })
                }
              >
                {STAFF_ROLES.map((role) => (
                  <NativeSelectOption key={role} value={role}>
                    {USER_ROLE_LABEL[role]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field label="상태" description={hint}>
              <NativeSelect
                value={form.status}
                disabled={pending}
                onChange={(event) =>
                  edit({ status: event.target.value as AdminUser['status'] })
                }
              >
                {statusChoices(user).map((status) => (
                  <NativeSelectOption key={status} value={status}>
                    {USER_STATUS_DISPLAY[status].label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {failure && (
              <p
                role="alert"
                className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
              >
                {failure.message}
              </p>
            )}
          </DialogBody>
          <DialogFooter divider>
            <Button disabled={pending} onClick={onClose}>
              취소
            </Button>
            <Button
              type="submit"
              variant={disabling ? 'danger' : 'primary'}
              disabled={!body}
              loading={pending}
              loadingText="저장 중"
            >
              {disabling ? '비활성화' : '저장'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
