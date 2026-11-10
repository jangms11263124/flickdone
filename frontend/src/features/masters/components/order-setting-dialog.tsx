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

/** 자동으로 넘어가는 주문과 넘어가지 않는 주문 (docs/api.md 7·8장, S15P31D110-282) */
export function AutoQueueConditions() {
  return (
    <ul className="list-disc pl-5 text-label text-muted-foreground">
      <li>
        주문 대금 입금을 확인할 때만 적용돼요. 재제작 추가 청구 입금에는
        적용되지 않아요.
      </li>
      <li>
        접수 · 확인 중 상태의 주문이에요. 접수 상태면 확인 중을 거쳐 제작 대기로
        넘어가요.
      </li>
      <li>주문에 검토 표시(예: 희망 납기보다 늦음)가 없어야 해요.</li>
      <li>견적이 운영자 검토를 한 번도 거치지 않은 자동 견적이어야 해요.</li>
    </ul>
  );
}
