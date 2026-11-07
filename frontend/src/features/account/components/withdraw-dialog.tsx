'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { PasswordInput } from '@/components/ui/password-input';
import { Sentences } from '@/components/ui/sentences';
import { withdrawAccount } from '@/features/auth/api/auth-api';
import { FormAlert } from '@/features/auth/components/auth-card';
import { endWithdrawnSession } from '@/features/auth/stores/session-store';
import { currentPasswordError } from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import {
  withdrawFailure,
  type WithdrawBlock,
} from '../utils/account-error-message';

/** 탈퇴를 마치면 홈으로 새로 연다. 메모리에 남은 앞 사용자의 화면 상태도 함께 지운다 */
const leaveToHome = () => globalThis.location.replace('/');

/**
 * 탈퇴 (DELETE /me). 화면의 '탈퇴하기'(글자 버튼)로 열고, 비밀번호를 다시 받아 대화상자의 '탈퇴하기'(위험 버튼)로 보낸다.
 * 성공하면 로그아웃하고 홈으로 간다. 비밀번호가 틀리면 칸 아래에, 끝나지 않은 주문 · 환불 · 검토 중 견적(409)이면
 * 무엇 때문인지와 볼 곳을 알리고 탈퇴 버튼을 잠근다(다시 눌러도 같은 결과). 닫았다 다시 열면 처음부터
 */
export function WithdrawDialog() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 보내는 중 · 떠나는 중에는 닫지 않는다. 닫으면 안의 폼이 사라져 다시 열 때 처음 상태로 돌아간다
  const changeOpen = (next: boolean) => {
    if (!busy) setOpen(next);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          variant="quiet"
          className="-mr-3 justify-self-end px-3 max-md:px-3"
        >
          탈퇴하기
        </Button>
      </DialogTrigger>
      <DialogContent>
        <WithdrawForm onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

function WithdrawForm({
  onBusyChange,
}: Readonly<{ onBusyChange: (busy: boolean) => void }>) {
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [alert, setAlert] = useState<string | null>(null);
  const [block, setBlock] = useState<WithdrawBlock | null>(null);
  // 탈퇴를 마치고 홈으로 떠나는 중. 페이지가 바뀔 때까지 버튼을 처리 중으로 둔다
  const [leaving, setLeaving] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = pending || leaving;
  // 칸에 붙일 수 없는 실패(409 · 연결 오류 등) 횟수. 처리 중에 꺼진 버튼에서 잃은 포커스를 되돌린다
  const [failures, setFailures] = useState(0);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);

  const focusPassword = () => focusField(formRef.current, 'password');

  // 버튼이 다시 켜지면 다시 누를 수 있는 탈퇴하기로, 잠겼으면(409) 돌아가기로 보낸다.
  // 기다리는 동안 고객이 옮긴 포커스는 빼앗지 않는다(잃어버린 때만)
  useEffect(() => {
    if (failures === 0 || busy) return;
    // 꺼진 버튼에서 잃은 포커스는 body나(브라우저) 대화상자 틀(Radix 포커스 가두기)로 간다
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      active.getAttribute('role') === 'dialog';
    if (!lost) return;
    (block ? backButtonRef : submitButtonRef).current?.focus();
  }, [failures, busy, block]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || block) return;
    const found = currentPasswordError(password);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setError(found);
      setAlert(null);
    });
    if (found) {
      focusPassword();
      return;
    }

    submitting.current = true;
    onBusyChange(true);
    startTransition(async () => {
      try {
        await withdrawAccount({ password });
        setLeaving(true);
        endWithdrawnSession(leaveToHome);
        return;
      } catch (failed) {
        const failure = withdrawFailure(failed);
        flushSync(() => {
          if (failure.kind === 'field') setError(failure.message);
          else if (failure.kind === 'block') setBlock(failure.block);
          else setAlert(failure.message);
          if (failure.kind !== 'field') setFailures((count) => count + 1);
        });
        if (failure.kind === 'field') focusPassword();
      }
      submitting.current = false;
      onBusyChange(false);
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>탈퇴할까요?</DialogTitle>
        <DialogDescription>
          <Sentences text="주문하지 않은 견적과 올린 파일은 지워지고 되돌릴 수 없어요. 주문 기록은 그대로 남아요." />
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          ref={formRef}
          id={formId}
          method="post"
          noValidate
          onSubmit={submit}
          className="grid gap-4 pb-1"
        >
          <Field label="비밀번호" error={error}>
            <PasswordInput
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(undefined);
                setAlert(null);
              }}
            />
          </Field>
          {alert && <FormAlert>{alert}</FormAlert>}
          {block && <BlockNotice block={block} />}
        </form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button ref={backButtonRef} disabled={busy}>
            돌아가기
          </Button>
        </DialogClose>
        <Button
          ref={submitButtonRef}
          type="submit"
          form={formId}
          variant="danger"
          loading={busy}
          loadingText="탈퇴하는 중"
          disabled={block !== null}
        >
          탈퇴하기
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * 탈퇴할 수 없는 이유(409 ACCOUNT_HAS_ACTIVE_ITEMS). 알리기만 하는 오류라 빨간 상자에 두고(docs/ui-rules.md 2.3),
 * 그 항목을 볼 수 있는 곳을 글자 링크로 잇는다(05-3 주문 실패 안내와 같다)
 */
function BlockNotice({ block }: Readonly<{ block: WithdrawBlock }>) {
  return (
    <div
      role="alert"
      className="grid gap-1 rounded-field bg-danger-bg p-3 text-label text-danger"
    >
      <p className="font-semibold">{block.title}</p>
      <p>
        <Sentences text={block.message} />
      </p>
      <Link
        href={block.link.href}
        className="inline-flex min-h-11 items-center justify-self-start font-semibold underline underline-offset-4"
      >
        {block.link.label}
      </Link>
    </div>
  );
}
