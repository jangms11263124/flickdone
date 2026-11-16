'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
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
import { focusField } from '@/features/auth/utils/focus-field';
import {
  addMaterial,
  patchMaterials,
  type Material,
  type Policy,
} from '../api/masters-api';
import { useSaveRequest } from '../hooks/use-save-request';
import {
  changedMaterialFields,
  changedMaterialFormFields,
  emptyMaterialForm,
  materialPatch,
  materialToForm,
  MATERIAL_FIELD_LABEL,
  validateMaterialForm,
  type MaterialErrors,
  type MaterialField,
  type MaterialForm,
} from '../utils/material-form';
import {
  CODE_HINT,
  krwHint,
  noteError,
  POLICY_LIMITS,
} from '../utils/number-input';
import { MATERIAL_SERVER_FIELDS, mapServerIssues } from '../utils/save-error';
import {
  ChangeNoteField,
  ChangeSummary,
  GroupFieldset,
  SaveFailureAlert,
} from './form-parts';

type MaterialDialogProps = {
  policy: Policy;
  /** 없으면 새 재질을 추가하고, 있으면 그 재질을 고친다 */
  material?: Material;
  onClose: () => void;
  /** 저장된 새 정책과 화면에 보일 결과 문구 */
  onSaved: (policy: Policy, message: string) => void;
  /** 버전 충돌 뒤 최신 정책 다시 불러오기 */
  onConflict: () => void;
};

// 오류가 여러 칸에 있으면 화면 위쪽 칸부터 포커스한다
const FOCUS_ORDER: MaterialField[] = [
  'code',
  'name',
  'pricePerCm3Krw',
  'densityGCm3',
  'supportFactor',
  'minWallMm',
  'layers',
  'finishesAllowed',
];

/** 재질 추가·편집 (F4-02). 저장 1번 = 정책 버전 1개 */
export function MaterialDialog({
  policy,
  material,
  onClose,
  onSaved,
  onConflict,
}: Readonly<MaterialDialogProps>) {
  const mode = material ? 'edit' : 'create';
  const [initial] = useState(() =>
    material ? materialToForm(material) : emptyMaterialForm(policy.finishes),
  );
  const [form, setForm] = useState<MaterialForm>(initial);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<MaterialErrors>({});
  const [noteMessage, setNoteMessage] = useState<string>();
  const [general, setGeneral] = useState<string[]>([]);
  const { pending, failure, run } = useSaveRequest();
  const formRef = useRef<HTMLFormElement>(null);
  const idBase = useId();

  const changed = changedMaterialFormFields(form, initial);
  const noChange = mode === 'edit' && changed.length === 0;

  // 고친 칸의 오류와 지난 저장 실패 안내는 새 입력으로 낡은 것이 되므로 치운다
  const update = (patch: Partial<MaterialForm>, fields: MaterialField[]) => {
    setForm((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const field of fields) delete next[field];
      return next;
    });
  };

  const showErrors = (next: MaterialErrors) => {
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
    const result = validateMaterialForm(form, {
      mode,
      takenCodes: policy.materials.map((m) => m.code),
      finishes: policy.finishes,
    });
    if (!result.ok || noteProblem) {
      showErrors(result.ok ? {} : result.errors);
      if (result.ok && noteProblem) focusField(formRef.current, 'changeNote');
      return;
    }
    if (
      material &&
      changedMaterialFields(material, result.value).length === 0
    ) {
      setGeneral(['바뀐 내용이 없어요.']);
      return;
    }

    const meta = {
      baseVersion: policy.version,
      ...(note.trim() ? { changeNote: note.trim() } : {}),
    };
    const saved = await run(() =>
      material
        ? patchMaterials(meta, [materialPatch(material, result.value)])
        : addMaterial(meta, result.value),
    );
    if (saved.ok) {
      onSaved(
        saved.policy,
        `‘${result.value.name}’ 재질을 ${material ? '수정' : '추가'}했어요.`,
      );
    } else if (saved.failure?.kind === 'validation') {
      const mapped = mapServerIssues(
        saved.failure.issues,
        'materials',
        result.value.code,
        MATERIAL_SERVER_FIELDS,
      );
      setGeneral(mapped.general);
      showErrors(mapped.fields);
    }
  };

  const updateLayer = (
    index: number,
    key: 'height' | 'seconds',
    value: string,
  ) =>
    update(
      {
        layers: form.layers.map((row, i) =>
          i === index ? { ...row, [key]: value } : row,
        ),
      },
      ['layers'],
    );

  const toggleFinish = (code: string, checked: boolean) =>
    update(
      {
        finishesAllowed: checked
          ? [...form.finishesAllowed, code]
          : form.finishesAllowed.filter((c) => c !== code),
      },
      ['finishesAllowed'],
    );

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="wide" aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{material ? '재질 편집' : '재질 추가'}</DialogTitle>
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
                label="cm³당 단가 (원)"
                description={krwHint(POLICY_LIMITS.materialPricePerCm3Krw)}
                error={errors.pricePerCm3Krw}
              >
                <Input
                  name="pricePerCm3Krw"
                  inputMode="numeric"
                  value={form.pricePerCm3Krw}
                  onChange={(event) =>
                    update({ pricePerCm3Krw: event.target.value }, [
                      'pricePerCm3Krw',
                    ])
                  }
                />
              </Field>
              <Field
                label="밀도 (g/cm³)"
                description="0보다 크고 999.999 이하"
                error={errors.densityGCm3}
              >
                <Input
                  name="densityGCm3"
                  inputMode="decimal"
                  value={form.densityGCm3}
                  onChange={(event) =>
                    update({ densityGCm3: event.target.value }, ['densityGCm3'])
                  }
                />
              </Field>
              <Field
                label="서포트 계수"
                description="0 이상 99.999 이하. 서포트 때문에 늘어나는 재료 비율이에요."
                error={errors.supportFactor}
              >
                <Input
                  name="supportFactor"
                  inputMode="decimal"
                  value={form.supportFactor}
                  onChange={(event) =>
                    update({ supportFactor: event.target.value }, [
                      'supportFactor',
                    ])
                  }
                />
              </Field>
              <Field
                label="최소 벽 두께 (mm)"
                description="이보다 얇으면 제작 경고가 나와요. 0보다 크고 99.99 이하"
                error={errors.minWallMm}
              >
                <Input
                  name="minWallMm"
                  inputMode="decimal"
                  value={form.minWallMm}
                  onChange={(event) =>
                    update({ minWallMm: event.target.value }, ['minWallMm'])
                  }
                />
              </Field>
            </div>

            <GroupFieldset
              legend="레이어 두께별 출력 시간"
              description="고객이 고를 수 있는 레이어 두께(mm)와, 그 두께로 한 층을 출력하는 데 걸리는 시간(초)이에요. 두께는 소수 둘째 자리까지 쓸 수 있어요."
              error={errors.layers}
              errorId={`${idBase}-layers-error`}
            >
              <ul className="grid gap-2">
                {form.layers.map((row, index) => (
                  <li
                    // 줄은 순서가 곧 정체라 순번을 key로 쓴다(입력 중 값이 바뀌어도 포커스가 유지된다)
                    key={index}
                    className="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
                  >
                    <Input
                      name={index === 0 ? 'layers' : `layers-${index}`}
                      inputMode="decimal"
                      placeholder="두께 (mm) 예: 0.10"
                      aria-label={`${index + 1}번째 줄 레이어 두께 (mm)`}
                      aria-invalid={errors.layers ? true : undefined}
                      value={row.height}
                      onChange={(event) =>
                        updateLayer(index, 'height', event.target.value)
                      }
                    />
                    <Input
                      name={`layers-seconds-${index}`}
                      inputMode="decimal"
                      placeholder="출력 시간 (초)"
                      aria-label={`${index + 1}번째 줄 레이어당 출력 시간 (초)`}
                      aria-invalid={errors.layers ? true : undefined}
                      value={row.seconds}
                      onChange={(event) =>
                        updateLayer(index, 'seconds', event.target.value)
                      }
                    />
                    <Button
                      size="icon"
                      variant="quiet"
                      aria-label={`${index + 1}번째 줄 삭제`}
                      disabled={form.layers.length === 1}
                      onClick={() =>
                        update(
                          {
                            layers: form.layers.filter((_, i) => i !== index),
                          },
                          ['layers'],
                        )
                      }
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
              <Button
                size="sm"
                variant="soft"
                className="w-fit"
                onClick={() =>
                  update(
                    { layers: [...form.layers, { height: '', seconds: '' }] },
                    [],
                  )
                }
              >
                <Plus aria-hidden="true" />줄 추가
              </Button>
            </GroupFieldset>

            <GroupFieldset
              legend="허용 후공정"
              description="이 재질을 고른 고객이 선택할 수 있는 후공정이에요. 사용 중인 재질은 필수 후공정을 모두 허용해야 해요."
              error={errors.finishesAllowed}
              errorId={`${idBase}-finishes-error`}
            >
              {policy.finishes.length === 0 ? (
                <p className="text-label text-muted-foreground">
                  등록된 후공정이 없어요.
                </p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {policy.finishes.map((finish, index) => (
                    <li key={finish.code}>
                      <label className="flex min-h-11 items-center gap-3 rounded-field border border-input px-3.5 py-2 text-label">
                        <input
                          type="checkbox"
                          name={
                            index === 0
                              ? 'finishesAllowed'
                              : `finishesAllowed-${finish.code}`
                          }
                          className="size-4 shrink-0 accent-primary"
                          checked={form.finishesAllowed.includes(finish.code)}
                          // 사용 중인 재질에서 필수 후공정은 뺄 수 없다
                          disabled={finish.required && form.active}
                          aria-invalid={
                            errors.finishesAllowed ? true : undefined
                          }
                          onChange={(event) =>
                            toggleFinish(finish.code, event.target.checked)
                          }
                        />
                        <span className="min-w-0 flex-1">{finish.name}</span>
                        {finish.required && <Badge tone="info">필수</Badge>}
                        {!finish.active && <Badge>비활성</Badge>}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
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
                labels={changed.map((field) => MATERIAL_FIELD_LABEL[field])}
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
              {material ? '저장' : '추가'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
