'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import { cn } from '@/lib/utils';
import { phoneDigits } from '@/shared/utils/phone';
import type { ShippingField, ShippingValues } from '../utils/order-shipping';
import type { PickedAddress } from './address-search-dialog';
import { ShippingInputs } from './shipping-inputs';

/**
 * 05-3 받는 분 · 배송 카드 (F3-02 P1, S15P31D110-290). 칸은 ShippingInputs(내 정보의 배송지 창과 같은 칸)를 쓴다.
 * 저장한 배송지가 있으면 제목 줄에 '배송지 목록'을 두어 골라 채우고, 칸 아래에는 children(배송지 목록에 저장)을 둔다
 */
export function OrderShippingFields({
  values,
  errors,
  disabled,
  manualAddress,
  owner,
  onChange,
  onFill,
  onPickAddress,
  onManualAddress,
  onOpenSaved,
  children,
}: Readonly<{
  values: ShippingValues;
  errors: FieldErrors<ShippingField>;
  disabled: boolean;
  /** 우편번호 · 주소를 직접 입력하는 중. 한 번 켜면 이 화면에 있는 동안 그대로다(주소 찾기로 다시 골라도 고칠 수 있다) */
  manualAddress: boolean;
  /** 값이 있는 회원 정보만 채운다. 없는 칸은 고객이 입력한 값을 유지한다 */
  owner?: Partial<Pick<ShippingValues, 'recipientName' | 'phone'>> | null;
  onChange: (field: ShippingField, value: string) => void;
  /** 여러 칸을 한 번에 바꾼다 (내 정보로 채우기) */
  onFill?: (patch: Partial<ShippingValues>) => void;
  onPickAddress: (address: PickedAddress) => void;
  onManualAddress: () => void;
  /** 저장한 배송지가 있을 때만 넘긴다. '배송지 목록'을 눌러 고르는 창을 연다 */
  onOpenSaved?: () => void;
  /** 칸 아래에 두는 것 (배송지 목록에 저장) */
  children?: ReactNode;
}>) {
  const sameAsOwner =
    owner != null &&
    (!owner.recipientName ||
      values.recipientName.trim() === owner.recipientName) &&
    (!owner.phone || phoneDigits(values.phone) === phoneDigits(owner.phone));
  const fillOwner = owner != null && onFill != null;
  // 버튼이 둘이면 휴대폰에서 제목 옆에 들어가지 않아 제목 아래 줄로 내리고 같은 폭으로 나눈다 (docs/ui-rules.md 7.1 · 7.2)
  const twoActions = fillOwner && onOpenSaved != null;

  return (
    <fieldset
      disabled={disabled}
      className="relative grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <legend className="float-left text-title font-semibold">
        받는 분 · 배송
      </legend>
      {/* 카드 안 보조 행동이라 옅은 파랑 soft + sm (docs/ui-rules.md 2.3). 제목 줄 오른쪽에 둔다 */}
      {(fillOwner || onOpenSaved) && (
        <div
          className={cn(
            'flex gap-2',
            twoActions
              ? 'max-sm:grid max-sm:grid-cols-2 sm:absolute sm:top-3 sm:right-4'
              : 'absolute top-3 right-4',
          )}
        >
          {onOpenSaved && (
            <Button
              type="button"
              variant="soft"
              size="sm"
              onClick={onOpenSaved}
            >
              배송지 목록
            </Button>
          )}
          {/* 다른 분께 보내려고 받는 분을 바꿨다가 다시 내게 보낼 때 (5차 QA 2번). 이미 내 정보면 잠근다 */}
          {fillOwner && (
            <Button
              type="button"
              variant="soft"
              size="sm"
              disabled={sameAsOwner}
              onClick={() => onFill(owner)}
            >
              내 정보로 채우기
            </Button>
          )}
        </div>
      )}
      <ShippingInputs
        values={values}
        errors={errors}
        disabled={disabled}
        manualAddress={manualAddress}
        onChange={onChange}
        onPickAddress={onPickAddress}
        onManualAddress={onManualAddress}
      />
      {children}
    </fieldset>
  );
}
