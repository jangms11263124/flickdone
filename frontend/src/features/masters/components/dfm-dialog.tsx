'use client';

import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { Policy } from '../api/masters-api';
import {
  changedDfmFormFields,
  DFM_FIELD_LABEL,
  DFM_LIMITS,
  DFM_SERVER_FIELDS,
  dfmToForm,
  validateDfmForm,
  type DfmField,
} from '../utils/dfm-form';
import { SettingDialog } from './setting-dialog';

const FOCUS_ORDER: DfmField[] = [
  'minWallFailMm',
  'minFeatureWarnMm',
  'overhangPercent',
];

type DfmDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/** DFM 기준값(DFM) 수정: 벽 두께 · 미세 형상 · 오버행 판정 기준 (F4-06, S15P31D110-84) */
export function DfmDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<DfmDialogProps>) {
  const initial = policy.settings.DFM;
  return (
    <SettingDialog
      policy={policy}
      settingKey="DFM"
      title="DFM 기준값 수정"
      description="올린 모델을 제작할 수 있는지 판정하는 기준이에요. 저장하면 새 정책 버전이 만들어지고 이후 견적의 DFM 판정에 바로 반영돼요."
      initial={dfmToForm(initial)}
      validate={(form) => validateDfmForm(form, initial)}
      changedFields={changedDfmFormFields}
      fieldLabel={DFM_FIELD_LABEL}
      focusOrder={FOCUS_ORDER}
      serverFields={DFM_SERVER_FIELDS}
      successMessage="DFM 기준값을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => {
        const text =
          (field: DfmField) => (event: { target: { value: string } }) =>
            update({ [field]: event.target.value }, [field]);
        return (
          <div className="grid items-start gap-5 sm:grid-cols-2">
            <Field
              label="벽 두께 제작 불가 기준 (mm)"
              description={`벽이 이 두께보다 얇으면 제작할 수 없다고 보고(FAIL) 운영자가 검토해요. 재질별 경고 기준(재질 관리)은 따로 있어요. 0보다 크고 ${DFM_LIMITS.thicknessMm} 이하, 소수 ${DFM_LIMITS.thicknessDigits}자리까지`}
              error={errors.minWallFailMm}
            >
              <Input
                name="minWallFailMm"
                inputMode="decimal"
                value={form.minWallFailMm}
                onChange={text('minWallFailMm')}
              />
            </Field>
            <Field
              label="미세 형상 경고 기준 (mm)"
              description={`가장 작은 형상이 이 크기보다 작으면 경고(WARN)해요. 0보다 크고 ${DFM_LIMITS.thicknessMm} 이하, 소수 ${DFM_LIMITS.thicknessDigits}자리까지`}
              error={errors.minFeatureWarnMm}
            >
              <Input
                name="minFeatureWarnMm"
                inputMode="decimal"
                value={form.minFeatureWarnMm}
                onChange={text('minFeatureWarnMm')}
              />
            </Field>
            <Field
              label="오버행 경고 비율 (%)"
              description={`아래로 향한 경사면(45° 초과)이 전체 면적에서 차지하는 비율이 이보다 크면 경고(WARN)해요. 0 이상 ${DFM_LIMITS.overhangPercent} 이하, 소수 ${DFM_LIMITS.percentDigits}자리까지`}
              error={errors.overhangPercent}
            >
              <Input
                name="overhangPercent"
                inputMode="decimal"
                value={form.overhangPercent}
                onChange={text('overhangPercent')}
              />
            </Field>
          </div>
        );
      }}
    </SettingDialog>
  );
}
