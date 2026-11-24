'use client';

import type { FormEvent, ReactNode, RefObject } from 'react';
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
import { CODE_HINT } from '../utils/number-input';
import type { SaveFailure } from '../utils/save-error';
import { ChangeNoteField, ChangeSummary, SaveFailureAlert } from './form-parts';

type EditorDialogProps = {
  title: string;
  description: string;
  pending: boolean;
  formRef: RefObject<HTMLFormElement | null>;
  onSubmit: (event: FormEvent) => void;
  onClose: () => void;
  /** 변경 사유 입력 값과 오류 */
  note: string;
  noteMessage?: string;
  onNoteChange: (value: string) => void;
  /** 바꾼 항목 이름. 없으면(추가할 때) 바꾼 항목 안내를 보이지 않는다 */
  summaryLabels?: readonly string[];
  failure: SaveFailure | null;
  /** 칸에 붙일 수 없는 안내 */
  general: readonly string[];
  /** 저장 요청 없이 생긴 안내(예: 바뀐 내용이 없어요)도 따로 보인다 */
  showLocalGeneral?: boolean;
  /** 버전 충돌 뒤 최신 정책 다시 불러오기 */
  onConflict: () => void;
  submitLabel: string;
  submitDisabled: boolean;
  /** 입력 칸들 */
  children: ReactNode;
};

/**
 * 정책을 고치는 대화상자 틀(재질 · 후공정 · 장비 · 설정 키). 저장 1번 = 정책 버전 1개.
 * 입력 칸 아래에 변경 사유 · 바꾼 항목 · 저장 실패 안내를 두고, 저장 중에는 닫거나 다시 보내지 못하게 한다.
 */
export function EditorDialog({
  title,
  description,
  pending,
  formRef,
  onSubmit,
  onClose,
  note,
  noteMessage,
  onNoteChange,
  summaryLabels,
  failure,
  general,
  showLocalGeneral = false,
  onConflict,
  submitLabel,
  submitDisabled,
  children,
}: Readonly<EditorDialogProps>) {
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="wide" aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={onSubmit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-5 py-4">
            {children}

            <ChangeNoteField
              value={note}
              error={noteMessage}
              onChange={onNoteChange}
            />
            {summaryLabels && <ChangeSummary labels={summaryLabels} />}
            <SaveFailureAlert
              failure={failure}
              general={general}
              onReload={onConflict}
            />
            {showLocalGeneral && failure === null && general.length > 0 && (
              <p role="alert" className="text-label text-danger">
                {general.join(' ')}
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
              loadingText="저장 중"
              disabled={submitDisabled}
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 재질 · 후공정의 코드와 이름 칸. 코드는 추가할 때만 고칠 수 있다 */
export function CodeNameFields({
  mode,
  code,
  name,
  errors,
  onCodeChange,
  onNameChange,
}: Readonly<{
  mode: 'create' | 'edit';
  code: string;
  name: string;
  errors: Readonly<{ code?: string; name?: string }>;
  onCodeChange: (value: string) => void;
  onNameChange: (value: string) => void;
}>) {
  return (
    <>
      <Field
        label="코드"
        description={
          mode === 'create'
            ? `${CODE_HINT}. 저장한 뒤에는 바꿀 수 없어요.`
            : '코드는 바꿀 수 없어요.'
        }
        error={errors.code}
      >
        <Input
          name="code"
          value={code}
          readOnly={mode === 'edit'}
          autoComplete="off"
          onChange={(event) => onCodeChange(event.target.value)}
        />
      </Field>
      <Field label="이름" error={errors.name}>
        <Input
          name="name"
          value={name}
          autoComplete="off"
          onChange={(event) => onNameChange(event.target.value)}
        />
      </Field>
    </>
  );
}
