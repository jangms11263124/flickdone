'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { FormAlert } from '@/features/auth/components/auth-card';
import { PrivacyConsent } from '@/features/auth/components/privacy-consent';
import {
  firstErrorField,
  type FieldErrors,
} from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import { ShippingInputs } from '@/features/quotes/components/shipping-inputs';
import type { ShippingValues } from '@/features/quotes/utils/order-shipping';
import {
  createAddress,
  updateAddress,
  type SavedAddress,
} from '../api/addresses-api';
import {
  ADDRESS_FIELDS,
  ADDRESS_LABEL_MAX,
  ADDRESS_PRIVACY_ITEMS,
  ADDRESS_PRIVACY_LABEL,
  EMPTY_ADDRESS,
  addressSaveFailure,
  addressValues,
  createAddressBody,
  updateAddressBody,
  validateAddress,
  type AddressField,
  type AddressValues,
} from '../utils/address-form';

/** 여는 까닭: 새 배송지(처음 값을 채워 열 수 있다) 또는 저장한 배송지 고치기 */
export type AddressFormTarget =
  | { mode: 'create'; initial?: Partial<ShippingValues> }
  | { mode: 'edit'; address: SavedAddress };

/**
 * 배송지 추가 · 수정 창 (POST · PATCH /me/addresses). 칸은 05-3 받는 분 · 배송과 같고(ShippingInputs) 맨 위에 배송지 이름(선택)을 더한다.
 * 첫 배송지와 이미 기본인 배송지는 '기본 배송지로 지정'을 체크한 채 잠근다(기본 배송지는 다른 배송지를 지정해야 바뀐다).
 * 칸 아래에 수집 · 이용 고지(항목 · 목적 · 보유 기간)를 '보기'로 펼쳐 둔다.
 * 저장하는 동안에는 닫지 않는다. 저장하면 onSaved로 넘기고 닫는다
 */
export function AddressFormDialog({
  target,
  count,
  limit,
  onOpenChange,
  onSaved,
  onGone,
}: Readonly<{
  /** null이면 닫혀 있다 */
  target: AddressFormTarget | null;
  /** 지금 저장한 배송지 수. 0이면 첫 배송지라 기본 배송지가 된다 */
  count: number;
  limit: number;
  onOpenChange: (open: boolean) => void;
  /** 저장했다. 목록을 맞추고 창을 닫는다(끝날 때까지 창을 잠가 둔다) */
  onSaved: (
    saved: SavedAddress,
    mode: AddressFormTarget['mode'],
  ) => Promise<void> | void;
  /** 고치려던 배송지가 그사이 없어졌다(404). 목록을 맞춘다 */
  onGone?: () => void;
}>) {
  // 닫히는 동안(사라지는 움직임)에도 내용을 그대로 두어 창 높이가 튀지 않게 한다
  const [shown, setShown] = useState(target);
  // 열 때마다 폼을 처음 상태로 연다
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  if (target !== null && target !== shown) {
    setShown(target);
    setOpened((times) => times + 1);
  }
  const formId = useId();
  const editing = shown?.mode === 'edit';

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? '배송지 수정' : '배송지 추가'}</DialogTitle>
          <DialogDescription className="sr-only">
            받는 분과 주소를 입력해주세요.
          </DialogDescription>
        </DialogHeader>
        {shown && (
          <AddressForm
            key={opened}
            formId={formId}
            target={shown}
            first={count === 0}
            limit={limit}
            onBusyChange={setBusy}
            onSaved={async (saved) => {
              // 목록을 맞추고 닫을 때까지 잠가 둔다
              await onSaved(saved, shown.mode);
              setBusy(false);
            }}
            onGone={onGone}
          />
        )}
        <DialogFooter>
          <Button disabled={busy} onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={busy}
            loadingText="저장하는 중"
          >
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddressForm({
  formId,
  target,
  first,
  limit,
  onBusyChange,
  onSaved,
  onGone,
}: Readonly<{
  formId: string;
  target: AddressFormTarget;
  first: boolean;
  limit: number;
  onBusyChange: (busy: boolean) => void;
  onSaved: (saved: SavedAddress) => Promise<void>;
  onGone?: (() => void) | undefined;
}>) {
  const formRef = useRef<HTMLFormElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [values, setValues] = useState<AddressValues>(() =>
    target.mode === 'edit'
      ? addressValues(target.address)
      : { ...EMPTY_ADDRESS, ...target.initial },
  );
  const [errors, setErrors] = useState<FieldErrors<AddressField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [manualAddress, setManualAddress] = useState(false);
  const [pending, setPending] = useState(false);
  // 첫 배송지 · 이미 기본인 배송지는 기본 배송지 그대로다
  const alwaysDefault =
    target.mode === 'edit' ? target.address.isDefault : first;
  const [makeDefault, setMakeDefault] = useState(false);

  const change = (patch: Partial<AddressValues>) => {
    setValues((current) => ({ ...current, ...patch }));
    // 고친 칸의 오류만 지운다. 주소 찾기로 고르면 우편번호 · 주소 오류가 함께 지워진다
    setErrors((current) => {
      const next = { ...current };
      for (const field of Object.keys(patch) as AddressField[])
        delete next[field];
      return next;
    });
    // 고친 입력에는 지난 제출의 실패 알림이 맞지 않는다
    setFormError(null);
  };
  const startManualAddress = () => {
    setManualAddress(true);
    // '주소 찾기로 주소를 골라주세요.'는 직접 입력하면 맞지 않아 지운다
    setErrors((current) => {
      const next = { ...current };
      delete next.postalCode;
      delete next.address1;
      return next;
    });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    const found = validateAddress(values, manualAddress);
    // 포커스를 옮기기 전에 입력에 오류가 이어져 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const firstError = firstErrorField(ADDRESS_FIELDS, found);
    if (firstError) {
      focusField(formRef.current, firstError);
      return;
    }

    submitting.current = true;
    setPending(true);
    onBusyChange(true);
    let saved: SavedAddress;
    try {
      saved =
        target.mode === 'edit'
          ? await updateAddress(
              target.address.addressId,
              updateAddressBody(values, makeDefault && !alwaysDefault),
            )
          : await createAddress(
              createAddressBody(values, makeDefault || alwaysDefault),
            );
    } catch (error) {
      const failure = addressSaveFailure(error, manualAddress, limit);
      flushSync(() => {
        setPending(false);
        if ('fields' in failure) setErrors(failure.fields);
        else setFormError(failure.message);
      });
      onBusyChange(false);
      if ('fields' in failure) {
        const field = firstErrorField(ADDRESS_FIELDS, failure.fields);
        if (field) focusField(formRef.current, field);
      } else if (failure.gone) onGone?.();
      submitting.current = false;
      return;
    }
    // 닫힐 때까지 잠근 채 둔다(다시 열면 새 폼이다)
    await onSaved(saved);
  };

  return (
    <DialogBody>
      <form
        ref={formRef}
        id={formId}
        noValidate
        onSubmit={submit}
        className="grid gap-4 pb-2"
      >
        <fieldset disabled={pending} className="grid gap-4">
          <legend className="sr-only">배송지</legend>
          <Field label="배송지 이름 (선택)" error={errors.label}>
            <Input
              name="label"
              value={values.label}
              onChange={(event) => change({ label: event.target.value })}
              placeholder="예: 집, 회사"
              maxLength={ADDRESS_LABEL_MAX}
            />
          </Field>
          <ShippingInputs
            values={values}
            errors={errors}
            disabled={pending}
            manualAddress={manualAddress}
            onChange={(field, value) => change({ [field]: value })}
            onPickAddress={change}
            onManualAddress={startManualAddress}
          />
          <label className="flex min-h-11 items-center gap-3 text-label">
            <Checkbox
              name="isDefault"
              checked={alwaysDefault || makeDefault}
              disabled={alwaysDefault}
              onChange={(event) => setMakeDefault(event.target.checked)}
            />
            기본 배송지로 지정
          </label>
        </fieldset>
        {/* 동의를 받는 줄이 아니라 체크박스 없이 고지 이름만 두고 '보기'로 펼친다 (docs/ui-rules.md 3.8, MR 458 리뷰) */}
        <PrivacyConsent
          items={ADDRESS_PRIVACY_ITEMS}
          label={`${ADDRESS_PRIVACY_LABEL} 보기`}
        >
          <span className="text-label text-muted-foreground">
            {ADDRESS_PRIVACY_LABEL}
          </span>
        </PrivacyConsent>
        {formError && <FormAlert>{formError}</FormAlert>}
      </form>
    </DialogBody>
  );
}
