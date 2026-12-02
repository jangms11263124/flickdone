'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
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
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { EMAIL_MAX } from '@/shared/utils/email';
import { inviteAdminUser, type AdminUser } from '../api/admin-users-api';
import {
  buildInviteRequest,
  EMPTY_INVITE_FORM,
  INVITE_ROLES,
  inviteFailure,
  NAME_MAX,
  validateInvite,
  type InviteFailure,
  type InviteForm,
  type InviteFormErrors,
  type InviteRole,
} from '../utils/invite-form';
import { USER_ROLE_LABEL } from '../utils/user-display';

type Props = {
  onClose: () => void;
  /** 초대 계정이 만들어졌다(201). 목록을 다시 불러오고 결과를 알려야 한다 */
  onInvited: (user: AdminUser) => void;
  /** 서버에 닿았는지 알 수 없어 계정이 만들어졌을 수 있다. 목록을 다시 불러와야 한다 */
  onUncertain: () => void;
};

/**
 * 운영자 초대 폼 (POST /admin/users/invite). 요청 중에는 닫히지 않고 다시 제출되지 않는다.
 * 닫으면 입력은 사라진다. 응답이 201이어도 메일 발송 실패는 알 수 없어, 안내는 목록의 다시 보내기로 이어 준다
 */
export function InviteDialog({
  onClose,
  onInvited,
  onUncertain,
}: Readonly<Props>) {
  const [form, setForm] = useState<InviteForm>(EMPTY_INVITE_FORM);
  const [errors, setErrors] = useState<InviteFormErrors>({});
  const [failure, setFailure] = useState<InviteFailure | null>(null);
  const [pending, setPending] = useState(false);
  // 상태 갱신 전에 한 번 더 눌러도 두 번 보내지 않는다
  const sending = useRef(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusAfterRequest = useRef<'email' | 'name' | null>(null);

  useEffect(() => {
    if (pending || !focusAfterRequest.current) return;
    (focusAfterRequest.current === 'email'
      ? emailInput
      : nameInput
    ).current?.focus();
    focusAfterRequest.current = null;
  }, [pending]);

  const edit = (values: Partial<InviteForm>) => {
    setForm((current) => ({ ...current, ...values }));
    setFailure(null);
    setErrors({});
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending.current) return;
    const problems = validateInvite(form);
    setErrors(problems);
    setFailure(null);
    if (problems.email || problems.name) {
      (problems.email ? emailInput : nameInput).current?.focus();
      return;
    }
    sending.current = true;
    setPending(true);
    try {
      onInvited(await inviteAdminUser(buildInviteRequest(form)));
    } catch (error) {
      const result = inviteFailure(error);
      if (result.field) {
        setErrors({ [result.field]: result.message });
        // 요청 중에는 칸이 비활성이라 포커스가 가지 않는다. 요청이 끝난 뒤 옮긴다
        focusAfterRequest.current = result.field;
      } else {
        setFailure(result);
      }
      if (result.uncertain) onUncertain();
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>운영자 초대</DialogTitle>
          <DialogDescription>
            입력한 이메일로 초대 메일을 보내요. 메일의 링크는 7일 동안 쓸 수
            있어요.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-4 py-4">
            <Field label="이메일" error={errors.email}>
              <Input
                ref={emailInput}
                type="email"
                autoComplete="off"
                maxLength={EMAIL_MAX}
                value={form.email}
                disabled={pending}
                onChange={(event) => edit({ email: event.target.value })}
              />
            </Field>
            <Field label="이름 (선택)" error={errors.name}>
              <Input
                ref={nameInput}
                autoComplete="off"
                maxLength={NAME_MAX}
                value={form.name}
                disabled={pending}
                onChange={(event) => edit({ name: event.target.value })}
              />
            </Field>
            <Field
              label="역할"
              description={
                form.role === 'ADMIN'
                  ? '관리자는 사용자와 역할도 관리할 수 있어요.'
                  : undefined
              }
            >
              <NativeSelect
                value={form.role}
                disabled={pending}
                onChange={(event) =>
                  edit({ role: event.target.value as InviteRole })
                }
              >
                {INVITE_ROLES.map((role) => (
                  <NativeSelectOption key={role} value={role}>
                    {USER_ROLE_LABEL[role]}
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
              variant="primary"
              loading={pending}
              loadingText="초대 중"
            >
              초대 메일 보내기
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
