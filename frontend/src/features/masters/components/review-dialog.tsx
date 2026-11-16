'use client';

import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { Policy } from '../api/masters-api';
import { krwHint, POLICY_LIMITS } from '../utils/number-input';
import {
  changedReviewFormFields,
  REVIEW_FIELD_LABEL,
  REVIEW_LIMITS,
  REVIEW_SERVER_FIELDS,
  reviewToForm,
  validateReviewForm,
  type ReviewField,
} from '../utils/review-form';
import { SettingDialog } from './setting-dialog';

// 오류가 여러 칸에 있으면 화면 위쪽 칸부터 포커스한다
const FOCUS_ORDER: ReviewField[] = [
  'quoteTotalKrw',
  'itemQuantity',
  'resinTankLiters',
  'clarificationRounds',
  'replyHours',
  'tolerancePercent',
];

type ReviewDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/**
 * 검토 조건(REVIEW) 수정: 운영자 검토로 넘기는 기준과 회신 목표 (F4-06, S15P31D110-84).
 * 주의·금지 키워드는 같은 REVIEW 설정이지만 다른 대화상자에서 고친다(키워드 대화상자).
 */
export function ReviewDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<ReviewDialogProps>) {
  const initial = policy.settings.REVIEW;
  return (
    <SettingDialog
      policy={policy}
      settingKey="REVIEW"
      title="검토 조건 수정"
      description="견적이 운영자 검토로 넘어가는 기준과 회신 목표예요. 저장하면 새 정책 버전이 만들어지고 이후 견적 판정에 바로 반영돼요."
      initial={reviewToForm(initial)}
      validate={(form) => validateReviewForm(form, initial)}
      changedFields={changedReviewFormFields}
      fieldLabel={REVIEW_FIELD_LABEL}
      focusOrder={FOCUS_ORDER}
      serverFields={REVIEW_SERVER_FIELDS}
      successMessage="검토 조건을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => {
        const text =
          (field: ReviewField) => (event: { target: { value: string } }) =>
            update({ [field]: event.target.value }, [field]);
        return (
          <div className="grid items-start gap-5 sm:grid-cols-2">
            <Field
              label="검토 금액 기준 (원)"
              description={`견적서 합계(공급가, 부가세 별도)가 이 금액 이상이면 운영자가 검토해요. ${krwHint(POLICY_LIMITS.reviewQuoteTotalKrw)}`}
              error={errors.quoteTotalKrw}
            >
              <Input
                name="quoteTotalKrw"
                inputMode="numeric"
                value={form.quoteTotalKrw}
                onChange={text('quoteTotalKrw')}
              />
            </Field>
            <Field
              label="검토 수량 기준 (개)"
              description={`품목 하나의 수량이 이 값 이상이면 운영자가 검토해요. 1 이상 ${REVIEW_LIMITS.itemQuantity.toLocaleString('ko-KR')} 이하의 정수`}
              error={errors.itemQuantity}
            >
              <Input
                name="itemQuantity"
                inputMode="numeric"
                value={form.itemQuantity}
                onChange={text('itemQuantity')}
              />
            </Field>
            <Field
              label="레진 탱크 용량 (L)"
              description={`서포트까지 합친 레진 사용량이 이 용량을 넘으면 운영자가 검토해요. 0보다 크고 ${REVIEW_LIMITS.resinTankLiters} 이하, 소수 ${REVIEW_LIMITS.resinTankDigits}자리까지 (1L = 1,000,000mm³)`}
              error={errors.resinTankLiters}
            >
              <Input
                name="resinTankLiters"
                inputMode="decimal"
                value={form.resinTankLiters}
                onChange={text('resinTankLiters')}
              />
            </Field>
            <Field
              label="되물음 최대 횟수 (회)"
              description={`말로 견적을 받을 때 고객에게 되묻는 최대 횟수예요. 넘으면 고객이 직접 입력해요. ${REVIEW_LIMITS.clarificationRounds.min} 이상 ${REVIEW_LIMITS.clarificationRounds.max} 이하의 정수`}
              error={errors.clarificationRounds}
            >
              <Input
                name="clarificationRounds"
                inputMode="numeric"
                value={form.clarificationRounds}
                onChange={text('clarificationRounds')}
              />
            </Field>
            <Field
              label="회신 목표 시간 (영업시간)"
              description={`검토를 맡긴 고객에게 안내하는 예상 회신 시각의 기준이에요. 영업시간과 휴일만 세요. 0보다 크고 ${REVIEW_LIMITS.replyHours} 이하, 소수 ${REVIEW_LIMITS.replyDigits}자리까지`}
              error={errors.replyHours}
            >
              <Input
                name="replyHours"
                inputMode="decimal"
                value={form.replyHours}
                onChange={text('replyHours')}
              />
            </Field>
            <Field
              label="치수 허용 비율 (%)"
              description={`사양서의 치수와 파일 치수를 비교할 때 같은 크기로 보는 차이예요. 축마다 파일 치수의 이 비율과 0.5mm 중 큰 값까지 허용해요. 0 이상 ${REVIEW_LIMITS.tolerancePercent} 이하, 소수 ${REVIEW_LIMITS.percentDigits}자리까지`}
              error={errors.tolerancePercent}
            >
              <Input
                name="tolerancePercent"
                inputMode="decimal"
                value={form.tolerancePercent}
                onChange={text('tolerancePercent')}
              />
            </Field>
          </div>
        );
      }}
    </SettingDialog>
  );
}
