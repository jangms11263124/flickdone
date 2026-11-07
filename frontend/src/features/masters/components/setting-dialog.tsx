'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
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
import { focusField } from '@/features/auth/utils/focus-field';
import {
  patchSetting,
  type EditableSettingKey,
  type Policy,
  type Settings,
} from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import { noteError } from '../utils/number-input';
import { mapSettingIssues } from '../utils/save-error';
import { ChangeNoteField, ChangeSummary, SaveFailureAlert } from './form-parts';

type Errors<Field extends string> = Partial<Record<Field, string>>;

export type SettingFormView<Form, Field extends string> = {
  form: Form;
  errors: Errors<Field>;
  /** 입력을 바꾼다. 고친 칸(fields)의 낡은 오류는 치운다 */
  update: (patch: Partial<Form>, fields: Field[]) => void;
};

type SettingDialogProps<
  K extends EditableSettingKey,
  Form,
  Field extends string,
> = {
  policy: Policy;
  settingKey: K;
  title: string;
  description: string;
  /** 처음 폼. 여기서 바뀐 칸만 변경으로 본다 */
  initial: Form;
  validate: (
    form: Form,
  ) => { ok: true; value: Settings[K] } | { ok: false; errors: Errors<Field> };
  changedFields: (form: Form, initial: Form) => Field[];
  fieldLabel: Readonly<Record<Field, string>>;
  /** 오류가 여러 칸에 있으면 이 순서로 첫 칸에 포커스한다. 입력의 name과 같다 */
  focusOrder: readonly Field[];
  /** 서버 필드 이름 → 입력 칸 */
  serverFields: Readonly<Record<string, Field>>;
  successMessage: string;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  /** 버전 충돌 뒤 최신 정책 다시 불러오기 */
  onConflict: () => void;
  /** 입력 칸들 */
  children: (view: SettingFormView<Form, Field>) => ReactNode;
};

/**
 * 설정 키 하나(PRICING · RAG · CALENDAR)를 고치는 대화상자 틀. 저장 1번 = 정책 버전 1개이고
 * PATCH /admin/settings/{key}로 그 키의 값 전체를 바꾼다. 바뀐 칸 안내 · 변경 사유 · 저장 실패 처리는 여기서 한다.
 */
export function SettingDialog<
  K extends EditableSettingKey,
  Form,
  Field extends string,
>({
  policy,
  settingKey,
  title,
  description,
  initial: initialForm,
  validate,
  changedFields,
  fieldLabel,
  focusOrder,
  serverFields,
  successMessage,
  onClose,
  onSaved,
  onConflict,
  children,
}: Readonly<SettingDialogProps<K, Form, Field>>) {
  const [initial] = useState(initialForm);
  const [form, setForm] = useState<Form>(initial);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors<Field>>({});
  const [noteMessage, setNoteMessage] = useState<string>();
  const [general, setGeneral] = useState<string[]>([]);
  const { pending, failure, run } = useSaveRequest();
  const formRef = useRef<HTMLFormElement>(null);

  const changed = changedFields(form, initial);

  const update = (patch: Partial<Form>, fields: Field[]) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  };

  const showErrors = (next: Errors<Field>) => {
    setErrors(next);
    const first = focusOrder.find((field) => next[field]);
    if (first) focusField(formRef.current, first);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setGeneral([]);
    const noteProblem = noteError(note) ?? undefined;
    setNoteMessage(noteProblem);
    const result = validate(form);
    if (!result.ok || noteProblem) {
      showErrors(result.ok ? {} : result.errors);
      if (result.ok && noteProblem) focusField(formRef.current, 'changeNote');
      return;
    }

    const meta = {
      baseVersion: policy.version,
      ...(note.trim() ? { changeNote: note.trim() } : {}),
    };
    const saved = await run(() => patchSetting(settingKey, meta, result.value));
    if (saved.ok) {
      onSaved(saved.policy, successMessage);
    } else if (saved.failure?.kind === 'validation') {
      const mapped = mapSettingIssues(
        saved.failure.issues,
        settingKey,
        serverFields,
      );
      setGeneral(mapped.general);
      showErrors(mapped.fields);
    }
  };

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
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-5 py-4">
            {children({ form, errors, update })}

            <ChangeNoteField
              value={note}
              error={noteMessage}
              onChange={(value) => {
                setNote(value);
                setNoteMessage(undefined);
              }}
            />
            <ChangeSummary labels={changed.map((field) => fieldLabel[field])} />
            <SaveFailureAlert
              failure={failure}
              general={general}
              onReload={onConflict}
            />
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
              disabled={changed.length === 0}
            >
              저장
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
