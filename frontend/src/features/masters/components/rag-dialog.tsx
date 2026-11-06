'use client';

import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { Policy } from '../api/masters-api';
import {
  changedRagFormFields,
  RAG_FIELD_LABEL,
  RAG_MAX,
  RAG_SERVER_FIELDS,
  ragToForm,
  validateRagForm,
  type RagField,
} from '../utils/rag-form';
import { SettingDialog } from './setting-dialog';

const FOCUS_ORDER: RagField[] = [
  'topK',
  'clampMin',
  'clampMax',
  'defaultWhenNoMatch',
];

type RagDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/** 유사 출력 이력(RAG) 보정 설정(RAG) 수정 (F4-02, S15P31D110-79) */
export function RagDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<RagDialogProps>) {
  const initial = policy.settings.RAG;
  return (
    <SettingDialog
      policy={policy}
      settingKey="RAG"
      title="이력 보정 수정"
      description="비슷한 과거 출력 이력으로 재료량과 출력 시간을 보정하는 기준이에요. 저장하면 새 정책 버전이 만들어지고 바로 견적에 반영돼요."
      initial={ragToForm(initial)}
      validate={(form) => validateRagForm(form, initial)}
      changedFields={changedRagFormFields}
      fieldLabel={RAG_FIELD_LABEL}
      focusOrder={FOCUS_ORDER}
      serverFields={RAG_SERVER_FIELDS}
      successMessage="이력 보정 설정을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => {
        const text =
          (field: RagField) => (event: { target: { value: string } }) =>
            update({ [field]: event.target.value }, [field]);
        return (
          <div className="grid items-start gap-5 sm:grid-cols-2">
            <Field
              label="참고할 이력 수 (건)"
              description={`비슷한 이력을 몇 건까지 참고할지 정해요. 1 이상 ${RAG_MAX} 이하의 정수`}
              error={errors.topK}
            >
              <Input
                name="topK"
                inputMode="numeric"
                value={form.topK}
                onChange={text('topK')}
              />
            </Field>
            <Field
              label="비슷한 이력이 없을 때 계수"
              description={`참고할 이력이 없을 때 쓰는 보정 계수예요. 1이면 보정하지 않아요. 0보다 크고 ${RAG_MAX} 이하`}
              error={errors.defaultWhenNoMatch}
            >
              <Input
                name="defaultWhenNoMatch"
                inputMode="decimal"
                value={form.defaultWhenNoMatch}
                onChange={text('defaultWhenNoMatch')}
              />
            </Field>
            <Field
              label="보정 계수 하한"
              description={`보정 계수가 이보다 작아지지 않게 해요. 0보다 크고 ${RAG_MAX} 이하, 소수 4자리까지`}
              error={errors.clampMin}
            >
              <Input
                name="clampMin"
                inputMode="decimal"
                value={form.clampMin}
                onChange={text('clampMin')}
              />
            </Field>
            <Field
              label="보정 계수 상한"
              description="보정 계수가 이보다 커지지 않게 해요. 하한 이상이어야 해요."
              error={errors.clampMax}
            >
              <Input
                name="clampMax"
                inputMode="decimal"
                value={form.clampMax}
                onChange={text('clampMax')}
              />
            </Field>
          </div>
        );
      }}
    </SettingDialog>
  );
}
