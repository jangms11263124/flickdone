'use client';

import { useState, type FormEvent } from 'react';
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
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
/** 이 대화상자가 맡는 처리. 품목 조정은 전용 대화상자(ReviewAdjustDialog)가 맡는다 */
type ResolveAction = 'approve' | 'reject';

/** 서버 검증(docs/api.md 6장)과 같다: 공백을 뺀 1~2000자 */
export const REVIEW_TEXT_MAX = 2000;

export type ReviewResolveForm = {
  /** 반려 사유. 승인에는 없다 */
  reason?: string;
  /** 운영자 메모. 비우면 보내지 않는다 */
  note?: string;
};

const COPY = {
  approve: {
    title: '이 견적을 승인할까요?',
    description:
      '승인하면 고객에게 견적이 도착하고 유효기간이 새로 시작돼요. 고객에게 결과 메일이 가요. 승인한 뒤에는 이 화면에서 되돌릴 수 없어요.',
    submit: '승인하기',
    submitting: '승인하는 중',
    variant: 'primary',
  },
  reject: {
    title: '이 견적을 반려할까요?',
    description:
      '반려하면 견적이 반려 상태가 되고 고객에게 반려 메일이 가요. 반려한 뒤에는 이 화면에서 되돌릴 수 없어요.',
    submit: '반려하기',
    submitting: '반려하는 중',
    variant: 'danger',
  },
} as const;

type Props = {
  action: ResolveAction | null;
  quoteNo: string;
  /** 요청 중이면 닫기·중복 제출을 막는다 */
  pending: boolean;
  /** 서버가 거절한 이유. 입력 검증 오류와 별개로 대화상자 안에 보인다 */
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (form: ReviewResolveForm) => void;
};

/**
 * 승인 확인(메모 선택)과 반려(사유 필수) 대화상자.
 * 입력은 열 때마다 비워지고, 닫히는 동안(요청 중)에는 닫히지 않아 요청 결과를 놓치지 않는다.
 */
export function ReviewResolveDialog({
  action,
  quoteNo,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: Readonly<Props>) {
  return (
    <Dialog
      open={action !== null}
      onOpenChange={(open) => {
        if (!pending) onOpenChange(open);
      }}
    >
      <DialogContent>
        {action && (
          <ResolveForm
            action={action}
            quoteNo={quoteNo}
            pending={pending}
            error={error}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 반려 사유 오류. 비었거나 너무 길면 문구, 아니면 null */
function rejectReasonError(trimmedReason: string): string | null {
  if (trimmedReason === '') return '반려 사유를 입력해주세요.';
  if (trimmedReason.length > REVIEW_TEXT_MAX)
    return `반려 사유는 ${REVIEW_TEXT_MAX.toLocaleString()}자 이하로 적어주세요.`;
  return null;
}

function ResolveForm({
  action,
  quoteNo,
  pending,
  error,
  onSubmit,
}: Readonly<
  Pick<Props, 'quoteNo' | 'pending' | 'error' | 'onSubmit'> & {
    action: ResolveAction;
  }
>) {
  const copy = COPY[action];
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const trimmedReason = reason.trim();
    const trimmedNote = note.trim();
    const nextReasonError =
      action === 'reject' ? rejectReasonError(trimmedReason) : null;
    const nextNoteError =
      trimmedNote.length > REVIEW_TEXT_MAX
        ? `메모는 ${REVIEW_TEXT_MAX.toLocaleString()}자 이하로 적어주세요.`
        : null;
    setReasonError(nextReasonError);
    setNoteError(nextNoteError);
    if (nextReasonError || nextNoteError) {
      // 첫 오류 입력으로 포커스를 옮긴다 (Field 계약)
      const target = nextReasonError ? 'reason' : 'note';
      event.currentTarget
        .querySelector<HTMLTextAreaElement>(`[name="${target}"]`)
        ?.focus();
      return;
    }
    onSubmit({
      ...(action === 'reject' && { reason: trimmedReason }),
      ...(trimmedNote !== '' && { note: trimmedNote }),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>
          견적 <span className="font-mono">{quoteNo}</span> · {copy.description}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="grid gap-4 py-3">
        {action === 'reject' && (
          <Field
            label="반려 사유 (필수)"
            error={reasonError}
            description="고객에게 반려 메일로 전달돼요. 고객이 이해할 수 있게 적어주세요."
          >
            <Textarea
              name="reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
            />
          </Field>
        )}
        <Field
          label="운영자 메모 (선택)"
          error={noteError}
          description="운영자만 보는 메모예요. 고객에게는 보이지 않아요."
        >
          <Textarea
            name="note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={pending}
          />
        </Field>
        {error && (
          <p role="alert" className="text-label text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={pending}>취소</Button>
        </DialogClose>
        <Button
          type="submit"
          variant={copy.variant}
          loading={pending}
          loadingText={copy.submitting}
        >
          {copy.submit}
        </Button>
      </DialogFooter>
    </form>
  );
}
