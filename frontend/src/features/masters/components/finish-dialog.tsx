'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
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
import { focusField } from '@/features/auth/utils/focus-field';
import {
  addFinish,
  patchFinishes,
  type Finish,
  type Policy,
  type PricingType,
} from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import {
  changedFinishFields,
  changedFinishFormFields,
  emptyFinishForm,
  finishPatch,
  finishToForm,
  FINISH_FIELD_LABEL,
  PRICING_TYPE_LABEL,
  validateFinishForm,
  type FinishErrors,
  type FinishField,
  type FinishForm,
} from '../utils/finish-form';
import {
  CODE_HINT,
  krwHint,
  noteError,
  POLICY_LIMITS,
} from '../utils/number-input';
import { FINISH_SERVER_FIELDS, mapServerIssues } from '../utils/save-error';
import {
  ChangeNoteField,
  ChangeSummary,
  GroupFieldset,
  SaveFailureAlert,
} from './form-parts';

type FinishDialogProps = {
  policy: Policy;
  /** 없으면 새 후공정을 추가하고, 있으면 그 후공정을 고친다 */
  finish?: Finish;
  onClose: () => void;
  /** 저장된 새 정책과 화면에 보일 결과 문구 */
  onSaved: (policy: Policy, message: string) => void;
  /** 버전 충돌 뒤 최신 정책 다시 불러오기 */
  onConflict: () => void;
};

const FOCUS_ORDER: FinishField[] = [
  'code',
  'name',
  'pricingType',
  'baseKrw',
  'krwPerCm2',
  'overhangMultiplier',
  'leadTimeAddDays',
  'required',
];

/** 후공정 추가·편집 (F4-02). 저장 1번 = 정책 버전 1개 */
export function FinishDialog({
  policy,
  finish,
  onClose,
  onSaved,
  onConflict,
}: Readonly<FinishDialogProps>) {
  const mode = finish ? 'edit' : 'create';
  const [initial] = useState(() =>
    finish ? finishToForm(finish) : emptyFinishForm(),
  );
  const [form, setForm] = useState<FinishForm>(initial);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FinishErrors>({});
  const [noteMessage, setNoteMessage] = useState<string>();
  const [general, setGeneral] = useState<string[]>([]);
  const { pending, failure, run } = useSaveRequest();
  const formRef = useRef<HTMLFormElement>(null);
  const idBase = useId();

  const changed = changedFinishFormFields(form, initial);
  const noChange = mode === 'edit' && changed.length === 0;

  // 고친 칸의 오류는 새 입력으로 낡은 것이 되므로 치운다. 필수 여부 오류는 재질 상태에 달려 있어 함께 다시 본다
  const update = (patch: Partial<FinishForm>, fields: FinishField[]) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  };

  const showErrors = (next: FinishErrors) => {
    setErrors(next);
    const first = FOCUS_ORDER.find((field) => next[field]);
    if (first) focusField(formRef.current, first);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setGeneral([]);
    const noteProblem = noteError(note) ?? undefined;
    setNoteMessage(noteProblem);
    const result = validateFinishForm(form, {
      mode,
      takenCodes: policy.finishes.map((f) => f.code),
      materials: policy.materials,
    });
    if (!result.ok || noteProblem) {
      showErrors(result.ok ? {} : result.errors);
      if (result.ok && noteProblem) focusField(formRef.current, 'changeNote');
      return;
    }
    if (finish && changedFinishFields(finish, result.value).length === 0) {
      setGeneral(['바뀐 내용이 없어요.']);
      return;
    }

    const meta = {
      baseVersion: policy.version,
      ...(note.trim() ? { changeNote: note.trim() } : {}),
    };
    const saved = await run(() =>
      finish
        ? patchFinishes(meta, [finishPatch(finish, result.value)])
        : addFinish(meta, result.value),
    );
    if (saved.ok) {
      onSaved(
        saved.policy,
        `‘${result.value.name}’ 후공정을 ${finish ? '수정' : '추가'}했어요.`,
      );
    } else if (saved.failure?.kind === 'validation') {
      const mapped = mapServerIssues(
        saved.failure.issues,
        'finishes',
        result.value.code,
        FINISH_SERVER_FIELDS,
      );
      setGeneral(mapped.general);
      showErrors(mapped.fields);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="wide" aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{finish ? '후공정 편집' : '후공정 추가'}</DialogTitle>
          <DialogDescription>
            저장하면 새 정책 버전이 만들어지고 바로 견적에 반영돼요.
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-5 py-4">
            {/* items-start: 칸마다 설명·오류 줄 수가 달라도 라벨 높이가 어긋나지 않게 위에서부터 놓는다 */}
            <div className="grid items-start gap-5 sm:grid-cols-2">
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
                  value={form.code}
                  readOnly={mode === 'edit'}
                  autoComplete="off"
                  onChange={(event) =>
                    update({ code: event.target.value }, ['code'])
                  }
                />
              </Field>
              <Field label="이름" error={errors.name}>
                <Input
                  name="name"
                  value={form.name}
                  autoComplete="off"
                  onChange={(event) =>
                    update({ name: event.target.value }, ['name'])
                  }
                />
              </Field>
              <Field
                label="비용 방식"
                description={
                  form.pricingType === 'PER_ITEM'
                    ? '수량과 상관없이 품목마다 한 번 붙는 비용이에요. 품목당 비용을 사용해요.'
                    : '표면적에 비례해 개당 붙는 비용이에요. cm²당 비용과 오버행 배수를 사용해요.'
                }
                error={errors.pricingType}
              >
                <NativeSelect
                  name="pricingType"
                  value={form.pricingType}
                  onChange={(event) =>
                    update({ pricingType: event.target.value as PricingType }, [
                      'pricingType',
                    ])
                  }
                >
                  {(Object.keys(PRICING_TYPE_LABEL) as PricingType[]).map(
                    (type) => (
                      <NativeSelectOption key={type} value={type}>
                        {PRICING_TYPE_LABEL[type]}
                      </NativeSelectOption>
                    ),
                  )}
                </NativeSelect>
              </Field>
              <Field
                label="추가 납기 (영업일)"
                description="0~365일. 예상 납기에 더해져요."
                error={errors.leadTimeAddDays}
              >
                <Input
                  name="leadTimeAddDays"
                  inputMode="numeric"
                  value={form.leadTimeAddDays}
                  onChange={(event) =>
                    update({ leadTimeAddDays: event.target.value }, [
                      'leadTimeAddDays',
                    ])
                  }
                />
              </Field>
              <Field
                label="품목당 비용 (원)"
                description={`품목당 고정 비용일 때 쓰는 값이에요. ${krwHint(POLICY_LIMITS.finishBaseKrw)}`}
                error={errors.baseKrw}
              >
                <Input
                  name="baseKrw"
                  inputMode="numeric"
                  value={form.baseKrw}
                  onChange={(event) =>
                    update({ baseKrw: event.target.value }, ['baseKrw'])
                  }
                />
              </Field>
              <Field
                label="cm²당 비용 (원)"
                description={`표면적 비례일 때 쓰는 값이에요. ${krwHint(POLICY_LIMITS.finishKrwPerCm2)}`}
                error={errors.krwPerCm2}
              >
                <Input
                  name="krwPerCm2"
                  inputMode="numeric"
                  value={form.krwPerCm2}
                  onChange={(event) =>
                    update({ krwPerCm2: event.target.value }, ['krwPerCm2'])
                  }
                />
              </Field>
              <Field
                label="오버행 배수"
                description="표면적 비례일 때 오버행 면에 곱해요. 0~99.99, 오버행 영향이 없으면 1이에요."
                error={errors.overhangMultiplier}
              >
                <Input
                  name="overhangMultiplier"
                  inputMode="decimal"
                  value={form.overhangMultiplier}
                  onChange={(event) =>
                    update({ overhangMultiplier: event.target.value }, [
                      'overhangMultiplier',
                    ])
                  }
                />
              </Field>
            </div>

            <GroupFieldset
              legend="필수 여부"
              description="필수 후공정은 모든 사용 중인 재질에 항상 포함되고, 비활성화할 수 없어요."
              error={errors.required}
              errorId={`${idBase}-required-error`}
            >
              <label className="flex min-h-11 items-center gap-3 rounded-field border border-input px-3.5 py-2 text-label">
                <input
                  type="checkbox"
                  name="required"
                  className="size-4 shrink-0 accent-primary"
                  checked={form.required}
                  aria-invalid={errors.required ? true : undefined}
                  onChange={(event) =>
                    update({ required: event.target.checked }, ['required'])
                  }
                />
                필수 후공정으로 지정
              </label>
            </GroupFieldset>

            <ChangeNoteField
              value={note}
              error={noteMessage}
              onChange={(value) => {
                setNote(value);
                setNoteMessage(undefined);
              }}
            />
            {mode === 'edit' && (
              <ChangeSummary
                labels={changed.map((field) => FINISH_FIELD_LABEL[field])}
              />
            )}
            <SaveFailureAlert
              failure={failure}
              general={general}
              onReload={onConflict}
            />
            {failure === null && general.length > 0 && (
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
              disabled={noChange}
            >
              {finish ? '저장' : '추가'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
