'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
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
  addMachine,
  patchMachine,
  type MachineProfile,
  type MachinePatch,
  type Policy,
} from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import {
  MACHINE_FIELDS,
  MACHINE_LABELS,
  machineIssueField,
  machineToForm,
  validateMachineForm,
  type MachineErrors,
  type MachineField,
} from '../utils/machine-form';
import {
  CODE_HINT,
  formatLimit,
  krwHint,
  noteError,
  POLICY_LIMITS,
} from '../utils/number-input';
import { ChangeNoteField, ChangeSummary, SaveFailureAlert } from './form-parts';

export function MachineDialog({
  policy,
  machine,
  onClose,
  onSaved,
  onConflict,
}: Readonly<{
  policy: Policy;
  machine?: MachineProfile;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
}>) {
  const [initial] = useState(() => machineToForm(machine));
  const [form, setForm] = useState(initial);
  const [note, setNote] = useState('');
  const [noteMessage, setNoteMessage] = useState<string>();
  const [errors, setErrors] = useState<MachineErrors>({});
  const [general, setGeneral] = useState<string[]>([]);
  const { pending, failure, run } = useSaveRequest();
  const formRef = useRef<HTMLFormElement>(null);
  const changed = MACHINE_FIELDS.filter((key) => form[key] !== initial[key]);
  const showErrors = (next: MachineErrors) => {
    setErrors(next);
    const first = MACHINE_FIELDS.find((key) => next[key]);
    if (first) focusField(formRef.current, first);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setGeneral([]);
    const noteProblem = noteError(note) ?? undefined;
    setNoteMessage(noteProblem);
    const result = validateMachineForm(form, policy, machine);
    if (!result.ok || noteProblem) {
      showErrors(result.ok ? {} : result.errors);
      if (result.ok && noteProblem) focusField(formRef.current, 'changeNote');
      return;
    }
    if (machine && !changed.length) return;
    const meta = {
      baseVersion: policy.version,
      ...(note.trim() ? { changeNote: note.trim() } : {}),
    };
    // PATCH는 경로에 코드를 넣고, 바뀐 필드만 보낸다. 상태 변경은 별도 확인 절차를 거친다.
    const patch: MachinePatch = Object.fromEntries(
      changed
        .filter((key) => key !== 'code')
        .map((key) => [key, result.value[key]]),
    );
    const saved = await run(() =>
      machine
        ? patchMachine(meta, machine.code, patch)
        : addMachine(meta, result.value),
    );
    if (saved.ok)
      onSaved(
        saved.policy,
        `‘${result.value.name}’ 장비를 ${machine ? '수정' : '추가'}했어요.`,
      );
    else if (saved.failure?.kind === 'validation') {
      const fields: MachineErrors = {};
      const messages: string[] = [];
      for (const issue of saved.failure.issues) {
        const key = machineIssueField(issue.path, result.value.code, !machine);
        if (key) fields[key] = issue.reason;
        else messages.push(issue.reason);
      }
      setGeneral(messages);
      showErrors(fields);
    }
  };
  const buildHint = `1~${formatLimit(POLICY_LIMITS.machineBuildMm)} 정수`;
  const hints: Partial<Record<MachineField, string>> = {
    code: `${CODE_HINT}. 저장 후 변경할 수 없어요.`,
    buildXMm: buildHint,
    buildYMm: buildHint,
    buildZMm: buildHint,
    setupSeconds: `0~${formatLimit(POLICY_LIMITS.machineSetupSeconds)} 정수 (24시간)`,
    hourlyRateKrw: krwHint(POLICY_LIMITS.machineHourlyRateKrw),
    layerHeightsMm:
      '쉼표로 구분해주세요. 예: 0.05, 0.10. 0보다 크고 9.99 이하, 소수 2자리까지',
    defaultLayerHeightMm: '지원 레이어 두께 중 하나를 입력해주세요.',
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="wide" aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{machine ? '장비 편집' : '장비 추가'}</DialogTitle>
          <DialogDescription>
            저장하면 새 정책 버전이 만들어져요. 기본 장비 선택은 단가 정책에서
            바꿀 수 있어요.
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-5 py-4">
            <fieldset
              disabled={pending}
              className="grid items-start gap-5 sm:grid-cols-2"
            >
              <legend className="sr-only">장비 프로필</legend>
              {MACHINE_FIELDS.map((key) => (
                <Field
                  key={key}
                  label={MACHINE_LABELS[key]}
                  description={hints[key]}
                  error={errors[key]}
                >
                  <Input
                    name={key}
                    value={form[key]}
                    readOnly={key === 'code' && !!machine}
                    inputMode={
                      key === 'code' || key === 'name'
                        ? 'text'
                        : key.includes('Layer') || key === 'layerHeightsMm'
                          ? 'decimal'
                          : 'numeric'
                    }
                    onChange={(event) => {
                      setForm((current) => ({
                        ...current,
                        [key]: event.target.value,
                      }));
                      setErrors((current) => ({
                        ...current,
                        [key]: undefined,
                      }));
                    }}
                  />
                </Field>
              ))}
            </fieldset>
            <ChangeNoteField
              value={note}
              error={noteMessage}
              onChange={(value) => {
                setNote(value);
                setNoteMessage(undefined);
              }}
            />
            {machine && (
              <ChangeSummary
                labels={changed.map((key) => MACHINE_LABELS[key])}
              />
            )}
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
              disabled={!!machine && !changed.length}
            >
              {machine ? '저장' : '추가'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
