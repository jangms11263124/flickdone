'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { focusField } from '@/features/auth/utils/focus-field';
import {
  addMachine,
  patchMachine,
  saveMeta,
  type MachineProfile,
  type Policy,
  type SaveMeta,
} from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import {
  MACHINE_FIELDS,
  MACHINE_LABELS,
  machinePatch,
  machineToForm,
  mapMachineIssues,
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
import { EditorDialog } from './editor-dialog';

/** 칸에 맞는 모바일 키보드: 코드·이름은 글자, 레이어 두께는 소수, 나머지는 정수 */
function machineInputMode(key: MachineField): 'text' | 'decimal' | 'numeric' {
  if (key === 'code' || key === 'name') return 'text';
  if (key.includes('Layer') || key === 'layerHeightsMm') return 'decimal';
  return 'numeric';
}

/** 편집이면 바뀐 칸만 PATCH로, 추가면 장비 전체를 보낸다 */
function saveMachine(
  meta: SaveMeta,
  machine: MachineProfile | undefined,
  changed: readonly MachineField[],
  value: MachineProfile,
): Promise<Policy> {
  return machine
    ? patchMachine(meta, machine.code, machinePatch(changed, value))
    : addMachine(meta, value);
}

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
  const savedVerb = machine ? '수정' : '추가';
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
    // PATCH는 경로에 코드를 넣고, 바뀐 필드만 보낸다. 상태 변경은 별도 확인 절차를 거친다.
    const meta = saveMeta(policy.version, note);
    const saved = await run(() =>
      saveMachine(meta, machine, changed, result.value),
    );
    if (saved.ok)
      onSaved(
        saved.policy,
        `‘${result.value.name}’ 장비를 ${savedVerb}했어요.`,
      );
    else if (saved.failure?.kind === 'validation') {
      const mapped = mapMachineIssues(
        saved.failure.issues,
        result.value.code,
        !machine,
      );
      setGeneral(mapped.general);
      showErrors(mapped.fields);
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
    <EditorDialog
      title={machine ? '장비 편집' : '장비 추가'}
      description="저장하면 새 정책 버전이 만들어져요. 기본 장비 선택은 단가 정책에서 바꿀 수 있어요."
      pending={pending}
      formRef={formRef}
      onSubmit={submit}
      onClose={onClose}
      note={note}
      noteMessage={noteMessage}
      onNoteChange={(value) => {
        setNote(value);
        setNoteMessage(undefined);
      }}
      summaryLabels={
        machine ? changed.map((key) => MACHINE_LABELS[key]) : undefined
      }
      failure={failure}
      general={general}
      onConflict={onConflict}
      submitLabel={machine ? '저장' : '추가'}
      submitDisabled={!!machine && !changed.length}
    >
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
              inputMode={machineInputMode(key)}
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
    </EditorDialog>
  );
}
