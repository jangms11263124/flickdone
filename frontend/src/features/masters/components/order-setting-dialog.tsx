'use client';

import { useId } from 'react';
import type { Policy } from '../api/masters-api';
import {
  changedOrderSettingFields,
  ORDER_FIELD_LABEL,
  ORDER_SERVER_FIELDS,
  orderSettingToForm,
  validateOrderSettingForm,
} from '../utils/order-setting-form';
import { AutoQueueConditions } from './auto-queue-conditions';
import { GroupFieldset } from './form-parts';
import { SettingDialog } from './setting-dialog';

type OrderSettingDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/**
 * 결제 확인 후 자동 제작 대기(ORDER) 수정 (S15P31D110-89).
 * 켜면 조건에 맞는 주문은 입금 확인 때 시스템이 제작 대기까지 넘기고, 끄면 모두 운영자가 직접 넘긴다.
 */
export function OrderSettingDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<OrderSettingDialogProps>) {
  const initial = policy.settings.ORDER;
  const idBase = useId();
  return (
    <SettingDialog
      policy={policy}
      settingKey="ORDER"
      title="결제 확인 후 자동 제작 대기 수정"
      description="입금을 확인한 주문을 운영자가 따로 제작 대기로 넘기지 않아도 되는지 정해요. 저장하면 새 정책 버전이 만들어지고 이후 입금 확인부터 바로 적용돼요. 이미 입금이 확인된 주문은 바뀌지 않아요."
      initial={orderSettingToForm(initial)}
      validate={(form) => validateOrderSettingForm(form, initial)}
      changedFields={changedOrderSettingFields}
      fieldLabel={ORDER_FIELD_LABEL}
      focusOrder={['autoQueue']}
      serverFields={ORDER_SERVER_FIELDS}
      successMessage="결제 확인 후 자동 제작 대기 설정을 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => (
        <GroupFieldset
          legend="자동 제작 대기"
          description="켜면 아래 조건에 모두 맞는 주문만 입금 확인 때 자동으로 넘어가요. 그 밖의 주문은 운영자가 직접 넘겨요."
          error={errors.autoQueue}
          errorId={`${idBase}-auto-queue-error`}
        >
          <label className="flex min-h-11 items-center gap-3 rounded-field border border-input px-3.5 py-2 text-label">
            <input
              type="checkbox"
              name="autoQueue"
              className="size-4 shrink-0 accent-primary"
              checked={form.autoQueue}
              aria-invalid={errors.autoQueue ? true : undefined}
              onChange={(event) =>
                update({ autoQueue: event.target.checked }, ['autoQueue'])
              }
            />
            <span className="min-w-0 flex-1">
              입금을 확인하면 자동으로 제작 대기로 넘기기
            </span>
          </label>
          <AutoQueueConditions />
        </GroupFieldset>
      )}
    </SettingDialog>
  );
}
