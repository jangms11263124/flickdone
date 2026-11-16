'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { FieldErrors } from '@/features/auth/utils/auth-validation';
import { formatPhoneInput, phoneDigits } from '@/shared/utils/phone';
import {
  SHIPPING_MAX,
  address1Input,
  postalCodeInput,
  type ShippingField,
  type ShippingValues,
} from '../utils/order-shipping';
import {
  AddressSearchDialog,
  type PickedAddress,
} from './address-search-dialog';

/**
 * 05-3 받는 분 · 배송 카드 (F3-02 P1, S15P31D110-290). 우편번호 · 주소는 주소 찾기로 채우고(읽기 전용 칸),
 * 칸을 눌러도 주소 찾기를 연다. 주소 찾기에서 '직접 입력하기'를 고르면(불러오지 못함 · 찾는 주소 없음) 두 칸을
 * 입력 칸으로 바꾼다(manualAddress, S15P31D110-332). 칸 name은 SHIPPING_FIELDS와 같아 제출할 때 첫 오류 칸으로 포커스를 옮길 수 있다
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
}>) {
  const [searching, setSearching] = useState(false);
  const postalRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLInputElement>(null);
  const openSearch = () => {
    if (!disabled) setSearching(true);
  };
  // 직접 입력할 때는 칸을 눌러도 주소 찾기를 열지 않는다
  const openSearchFromField = manualAddress ? undefined : openSearch;

  const text = (field: ShippingField) => ({
    name: field,
    value: values[field],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      onChange(field, event.target.value),
  });
  // 연락처는 끝에 쓰는 동안 하이픈을 넣는다. 가운데를 고칠 때 바꾸면 글자 자리(커서)가 끝으로 튀어 그대로 둔다
  const phoneChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { value, selectionStart } = event.target;
    onChange(
      'phone',
      selectionStart === null || selectionStart === value.length
        ? formatPhoneInput(value)
        : value,
    );
  };

  const sameAsOwner =
    owner != null &&
    (!owner.recipientName ||
      values.recipientName.trim() === owner.recipientName) &&
    (!owner.phone || phoneDigits(values.phone) === phoneDigits(owner.phone));

  return (
    <fieldset
      disabled={disabled}
      className="relative grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <legend className="float-left text-title font-semibold">
        받는 분 · 배송
      </legend>
      {/* 다른 분께 보내려고 받는 분을 바꿨다가 다시 내게 보낼 때 (5차 QA 2번). 제목 줄 오른쪽에 둔다.
          카드 안 보조 행동이라 옅은 파랑 soft + sm (docs/ui-rules.md 2.3). 이미 내 정보면 잠근다 */}
      {owner && onFill && (
        <Button
          type="button"
          variant="soft"
          size="sm"
          disabled={sameAsOwner}
          onClick={() => onFill(owner)}
          className="absolute top-3 right-4"
        >
          내 정보로 채우기
        </Button>
      )}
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
            onChange={phoneChange}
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
              ref={postalRef}
              name="postalCode"
              value={values.postalCode}
              readOnly={!manualAddress}
              onClick={openSearchFromField}
              onChange={(event) =>
                onChange('postalCode', postalCodeInput(event.target.value))
              }
              inputMode="numeric"
              placeholder={manualAddress ? '5자리 숫자' : undefined}
              autoComplete="shipping postal-code"
              className="w-32 tabular-nums"
            />
            <Button type="button" onClick={openSearch} className="shrink-0">
              주소 찾기
            </Button>
          </div>
        </Field>
        <Field label="주소" error={errors.address1}>
          {/* 긴 주소가 휴대폰에서 잘리지 않게 내용만큼 줄을 늘린다. field-sizing을 모르는 Safari를 위해 휴대폰은 두 줄 높이로 시작한다 */}
          <Textarea
            name="address1"
            value={values.address1}
            readOnly={!manualAddress}
            rows={1}
            onClick={openSearchFromField}
            onChange={(event) =>
              onChange('address1', address1Input(event.target.value))
            }
            // 기본 주소는 한 줄이라 Enter로 줄을 바꾸지 않는다(긴 주소는 칸 폭에서 저절로 줄을 바꾼다)
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                event.preventDefault();
            }}
            placeholder={manualAddress ? '도로명 또는 지번 주소' : undefined}
            maxLength={SHIPPING_MAX.address1}
            autoComplete="shipping address-line1"
            className="min-h-11 resize-none field-sizing-content max-md:min-h-18"
          />
        </Field>
        {/* 배송에 꼭 필요해 필수로 받는다. 예시 글은 두지 않는다 (2차 QA 16) */}
        <Field label="상세 주소 (필수)" error={errors.address2}>
          <Input
            ref={detailRef}
            {...text('address2')}
            autoComplete="shipping address-line2"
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
        onManual={onManualAddress}
        focusAfterPick={() => detailRef.current?.focus()}
        focusAfterManual={() => postalRef.current?.focus()}
      />
    </fieldset>
  );
}
