'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import {
  SHIPPING_MAX,
  type ShippingField,
  type ShippingValues,
} from '../utils/order-shipping';
import {
  AddressSearchDialog,
  type PickedAddress,
} from './address-search-dialog';

/**
 * 05-3 받는 분 · 배송 카드 (F3-02 P1, S15P31D110-290). 우편번호 · 주소는 주소 찾기로만 채우고(읽기 전용 칸),
 * 칸을 눌러도 주소 찾기를 연다. 칸 name은 SHIPPING_FIELDS와 같아 제출할 때 첫 오류 칸으로 포커스를 옮길 수 있다
 */
export function OrderShippingFields({
  values,
  errors,
  disabled,
  onChange,
  onPickAddress,
}: Readonly<{
  values: ShippingValues;
  errors: FieldErrors<ShippingField>;
  disabled: boolean;
  onChange: (field: ShippingField, value: string) => void;
  onPickAddress: (address: PickedAddress) => void;
}>) {
  const [searching, setSearching] = useState(false);
  const detailRef = useRef<HTMLInputElement>(null);
  const openSearch = () => {
    if (!disabled) setSearching(true);
  };

  const text = (field: ShippingField) => ({
    name: field,
    value: values[field],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      onChange(field, event.target.value),
  });

  return (
    <fieldset
      disabled={disabled}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <legend className="float-left text-title font-semibold">
        받는 분 · 배송
      </legend>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Field label="받는 분" error={errors.recipientName}>
          <Input
            {...text('recipientName')}
            autoComplete="shipping name"
            maxLength={SHIPPING_MAX.recipientName}
          />
        </Field>
        <Field label="연락처" error={errors.phone}>
          <Input
            {...text('phone')}
            type="tel"
            inputMode="tel"
            autoComplete="shipping tel"
            // 예시 번호는 받는 분 이름 옆에서 입력한 값처럼 보여 할 일만 적는다
            placeholder="숫자만 입력해도 돼요"
            maxLength={SHIPPING_MAX.phone}
          />
        </Field>
      </div>
      <div className="grid gap-4">
        {/* 오류 문구는 칸과 버튼 줄 아래 전체 폭에 붙는다. 칸 이름은 Field가 안의 입력(우편번호)에 잇는다 */}
        <Field label="우편번호" error={errors.postalCode}>
          <div className="flex gap-2">
            <Input
              name="postalCode"
              value={values.postalCode}
              readOnly
              onClick={openSearch}
              autoComplete="shipping postal-code"
              className="w-32 tabular-nums"
            />
            <Button type="button" onClick={openSearch} className="shrink-0">
              주소 찾기
            </Button>
          </div>
        </Field>
        <Field label="주소">
          {/* 긴 주소가 휴대폰에서 잘리지 않게 내용만큼 줄을 늘린다. field-sizing을 모르는 Safari를 위해 휴대폰은 두 줄 높이로 시작한다 */}
          <Textarea
            name="address1"
            value={values.address1}
            readOnly
            rows={1}
            onClick={openSearch}
            autoComplete="shipping address-line1"
            className="min-h-12 resize-none field-sizing-content max-md:min-h-18"
          />
        </Field>
        <Field label="상세 주소 (선택)" error={errors.address2}>
          <Input
            ref={detailRef}
            {...text('address2')}
            autoComplete="shipping address-line2"
            placeholder="동 · 호수"
            maxLength={SHIPPING_MAX.address2}
          />
        </Field>
        <Field label="배송 요청 (선택)" error={errors.note}>
          <Input
            {...text('note')}
            placeholder="예: 문 앞에 놓아주세요"
            maxLength={SHIPPING_MAX.note}
          />
        </Field>
      </div>
      <AddressSearchDialog
        open={searching}
        onOpenChange={setSearching}
        onPick={onPickAddress}
        focusAfterPick={() => detailRef.current?.focus()}
      />
    </fieldset>
  );
}
