'use client';

import { useId } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import type { Policy } from '../api/masters-api';
import {
  changedPricingFormFields,
  PRICING_FIELD_LABEL,
  PRICING_LIMITS,
  PRICING_SERVER_FIELDS,
  pricingToForm,
  validatePricingForm,
  type PricingField,
} from '../utils/pricing-form';
import { KRW_HINT } from '../utils/number-input';
import { GroupFieldset } from './form-parts';
import { SettingDialog } from './setting-dialog';

// 오류가 여러 칸에 있으면 화면 위쪽 칸부터 포커스한다
const FOCUS_ORDER: PricingField[] = [
  'marginPercent',
  'vatPercent',
  'minimumOrderKrw',
  'roundingUnitKrw',
  'quoteValidityDays',
  'standardLeadTimeBusinessDays',
  'nestingGapMm',
  'defaultMachineCode',
  'discounts',
];

type PricingDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/** 견적 단가·판매 조건(PRICING) 수정 (F4-02, S15P31D110-79) */
export function PricingDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<PricingDialogProps>) {
  const initial = policy.settings.PRICING;
  const idBase = useId();
  return (
    <SettingDialog
      policy={policy}
      settingKey="PRICING"
      title="견적 단가 · 판매 조건 수정"
      description="저장하면 새 정책 버전이 만들어지고 바로 견적에 반영돼요. 이미 확정된 견적의 금액은 바뀌지 않아요."
      initial={pricingToForm(initial)}
      validate={(form) =>
        validatePricingForm(form, { initial, machines: policy.machineProfiles })
      }
      changedFields={changedPricingFormFields}
      fieldLabel={PRICING_FIELD_LABEL}
      focusOrder={FOCUS_ORDER}
      serverFields={PRICING_SERVER_FIELDS}
      successMessage="견적 단가 · 판매 조건을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => {
        const text =
          (field: Exclude<PricingField, 'discounts' | 'defaultMachineCode'>) =>
          (event: { target: { value: string } }) =>
            update({ [field]: event.target.value }, [field]);
        // 기본 장비가 지금은 쓰지 않는 장비여도 현재 값은 목록에 남겨 무엇이 골라져 있는지 보이게 한다
        const machines = policy.machineProfiles.filter(
          (m) => m.active || m.code === form.defaultMachineCode,
        );
        return (
          <>
            <div className="grid items-start gap-5 sm:grid-cols-2">
              <Field
                label="마진율 (%)"
                description={`원가에 더하는 이익 비율이에요. 0 이상 ${PRICING_LIMITS.marginPercent.toLocaleString('ko-KR')} 이하, 소수 ${PRICING_LIMITS.percentDigits}자리까지`}
                error={errors.marginPercent}
              >
                <Input
                  name="marginPercent"
                  inputMode="decimal"
                  value={form.marginPercent}
                  onChange={text('marginPercent')}
                />
              </Field>
              <Field
                label="부가세율 (%)"
                description={`0 이상 ${PRICING_LIMITS.vatPercent} 이하, 소수 ${PRICING_LIMITS.percentDigits}자리까지`}
                error={errors.vatPercent}
              >
                <Input
                  name="vatPercent"
                  inputMode="decimal"
                  value={form.vatPercent}
                  onChange={text('vatPercent')}
                />
              </Field>
              <Field
                label="최소 주문 금액 (원)"
                description={`이보다 작으면 최소 금액으로 청구해요. ${KRW_HINT}`}
                error={errors.minimumOrderKrw}
              >
                <Input
                  name="minimumOrderKrw"
                  inputMode="numeric"
                  value={form.minimumOrderKrw}
                  onChange={text('minimumOrderKrw')}
                />
              </Field>
              <Field
                label="금액 반올림 단위 (원)"
                description={`견적 금액을 이 단위로 맞춰요. 1 이상의 정수, ${KRW_HINT}`}
                error={errors.roundingUnitKrw}
              >
                <Input
                  name="roundingUnitKrw"
                  inputMode="numeric"
                  value={form.roundingUnitKrw}
                  onChange={text('roundingUnitKrw')}
                />
              </Field>
              <Field
                label="견적 유효기간 (일)"
                description={`1 이상 ${PRICING_LIMITS.days} 이하의 정수`}
                error={errors.quoteValidityDays}
              >
                <Input
                  name="quoteValidityDays"
                  inputMode="numeric"
                  value={form.quoteValidityDays}
                  onChange={text('quoteValidityDays')}
                />
              </Field>
              <Field
                label="기본 납기 (영업일)"
                description={`후공정 추가일을 더하기 전 기본 일수예요. 1 이상 ${PRICING_LIMITS.days} 이하의 정수`}
                error={errors.standardLeadTimeBusinessDays}
              >
                <Input
                  name="standardLeadTimeBusinessDays"
                  inputMode="numeric"
                  value={form.standardLeadTimeBusinessDays}
                  onChange={text('standardLeadTimeBusinessDays')}
                />
              </Field>
              <Field
                label="동시 적재 간격 (mm)"
                description={`한 판에 여러 개를 놓을 때 모델 사이에 두는 여유 간격이에요. 0 이상 ${PRICING_LIMITS.nestingGapMm} 이하, 소수 2자리까지`}
                error={errors.nestingGapMm}
              >
                <Input
                  name="nestingGapMm"
                  inputMode="decimal"
                  value={form.nestingGapMm}
                  onChange={text('nestingGapMm')}
                />
              </Field>
              <Field
                label="기본 장비"
                description="견적 계산에 쓰는 장비예요. 사용 중인 장비만 고를 수 있어요."
                error={errors.defaultMachineCode}
              >
                <NativeSelect
                  name="defaultMachineCode"
                  value={form.defaultMachineCode}
                  onChange={(event) =>
                    update({ defaultMachineCode: event.target.value }, [
                      'defaultMachineCode',
                    ])
                  }
                >
                  {machines.map((machine) => (
                    <NativeSelectOption key={machine.code} value={machine.code}>
                      {machine.name}
                      {machine.active ? '' : ' (비활성)'}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </div>

            <GroupFieldset
              legend="수량 할인"
              description="주문 수량이 ‘최소 수량’ 이상이면 가장 큰 구간의 할인율을 적용해요. 구간이 없으면 할인하지 않아요. 같은 수량은 한 번만 쓸 수 있어요."
              error={errors.discounts}
              errorId={`${idBase}-discounts-error`}
            >
              {form.discounts.length === 0 ? (
                <p className="text-label text-muted-foreground">
                  할인 구간이 없어요.
                </p>
              ) : (
                <ul className="grid gap-2">
                  {form.discounts.map((row, index) => (
                    <li
                      // 줄은 순서가 곧 정체라 순번을 key로 쓴다(입력 중 값이 바뀌어도 포커스가 유지된다)
                      key={index}
                      className="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
                    >
                      <Input
                        name={index === 0 ? 'discounts' : `discounts-${index}`}
                        inputMode="numeric"
                        placeholder="최소 수량 (개)"
                        aria-label={`${index + 1}번째 구간 최소 수량 (개)`}
                        aria-invalid={errors.discounts ? true : undefined}
                        value={row.minQty}
                        onChange={(event) =>
                          update(
                            {
                              discounts: form.discounts.map((r, i) =>
                                i === index
                                  ? { ...r, minQty: event.target.value }
                                  : r,
                              ),
                            },
                            ['discounts'],
                          )
                        }
                      />
                      <Input
                        name={`discounts-percent-${index}`}
                        inputMode="decimal"
                        placeholder="할인율 (%)"
                        aria-label={`${index + 1}번째 구간 할인율 (%)`}
                        aria-invalid={errors.discounts ? true : undefined}
                        value={row.discountPercent}
                        onChange={(event) =>
                          update(
                            {
                              discounts: form.discounts.map((r, i) =>
                                i === index
                                  ? {
                                      ...r,
                                      discountPercent: event.target.value,
                                    }
                                  : r,
                              ),
                            },
                            ['discounts'],
                          )
                        }
                      />
                      <Button
                        size="icon"
                        variant="quiet"
                        aria-label={`${index + 1}번째 구간 삭제`}
                        onClick={() =>
                          update(
                            {
                              discounts: form.discounts.filter(
                                (_, i) => i !== index,
                              ),
                            },
                            ['discounts'],
                          )
                        }
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                size="sm"
                variant="soft"
                className="w-fit"
                onClick={() =>
                  update(
                    {
                      discounts: [
                        ...form.discounts,
                        { minQty: '', discountPercent: '' },
                      ],
                    },
                    [],
                  )
                }
              >
                <Plus aria-hidden="true" />
                구간 추가
              </Button>
            </GroupFieldset>
          </>
        );
      }}
    </SettingDialog>
  );
}
