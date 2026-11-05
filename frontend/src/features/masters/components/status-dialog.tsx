'use client';

import { useState, type FormEvent } from 'react';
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
import type { Policy } from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import { noteError } from '../utils/number-input';
import { ChangeNoteField, SaveFailureAlert } from './form-parts';

type StatusDialogProps = {
  title: string;
  description: string;
  confirmLabel: string;
  /** 비활성화처럼 되돌리기 번거로운 동작은 위험 버튼으로 보인다 */
  danger?: boolean;
  /** 저장 요청. 변경 사유(없으면 undefined)를 받아 새 정책을 돌려준다 */
  save: (changeNote: string | undefined) => Promise<Policy>;
  successMessage: string;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  /** 버전 충돌 뒤 최신 정책 다시 불러오기 */
  onConflict: () => void;
};

/**
 * 재질·후공정의 비활성화·재활성화 확인. 삭제 API는 없고 `active`만 바꾼다.
 * 비활성화해도 이미 확정된 견적은 유효기간 동안 구매할 수 있다(docs/api.md 9장)
 */
export function StatusDialog({
  title,
  description,
  confirmLabel,
  danger = false,
  save,
  successMessage,
  onClose,
  onSaved,
  onConflict,
}: Readonly<StatusDialogProps>) {
  const [note, setNote] = useState('');
  const [noteMessage, setNoteMessage] = useState<string>();
  const { pending, failure, run } = useSaveRequest();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const problem = noteError(note) ?? undefined;
    setNoteMessage(problem);
    if (problem) return;
    const saved = await run(() => save(note.trim() || undefined));
    if (saved.ok) onSaved(saved.policy, successMessage);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-4 py-4">
            <ChangeNoteField
              value={note}
              error={noteMessage}
              onChange={(value) => {
                setNote(value);
                setNoteMessage(undefined);
              }}
            />
            <SaveFailureAlert
              failure={failure}
              general={
                failure?.kind === 'validation'
                  ? failure.issues.map((issue) => issue.reason)
                  : []
              }
              onReload={onConflict}
            />
          </DialogBody>
          <DialogFooter divider>
            <Button disabled={pending} onClick={onClose}>
              취소
            </Button>
            <Button
              type="submit"
              variant={danger ? 'danger' : 'primary'}
              loading={pending}
              loadingText="저장 중"
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
