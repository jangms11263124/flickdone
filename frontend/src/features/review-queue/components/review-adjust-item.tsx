'use client';

import type { ReactNode } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { Policy } from '@/features/masters/api/masters-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import type { ReviewTaskDetail } from '../types';
import {
  ADJUST_ORIENTATIONS,
  activeMaterials,
  changeMaterial,
  changedFields,
  requiredFinishes,
  selectableFinishes,
  selectableLayerHeights,
  type AdjustField,
  type AdjustItemErrors,
  type AdjustItemForm,
  type AdjustItemKind,
} from '../utils/adjust-form';
import { orientationLabel, pricingSourceLabel } from '../utils/review-labels';

type Item = ReviewTaskDetail['items'][number];

const won = (amount: number) => `${amount.toLocaleString('ko-KR')}원`;

/** 라벨 옆에 바뀐 칸임을 알린다. 색만으로 구분하지 않도록 글자를 쓴다 */
function Label({
  children,
  changed,
}: Readonly<{
  children: ReactNode;
  changed: boolean;
}>) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {children}
      {changed && <Badge tone="info">변경됨</Badge>}
    </span>
  );
}

const materialNameOf = (policy: Policy, code: string) =>
  policy.materials.find((m) => m.code === code)?.name ?? code;
const finishNameOf = (policy: Policy, code: string) =>
  policy.finishes.find((f) => f.code === code)?.name ?? code;

/** 단가 칸의 "현재" 값. 가격 출처가 있으면 괄호로 붙인다 */
function currentPriceText(item: Item) {
  if (!item.price) return '가격 없음';
  const source = item.pricingSource
    ? ` (${pricingSourceLabel(item.pricingSource)})`
    : '';
  return `${won(item.price.unitPrice)}${source}`;
}

/** 칸마다 보이는 "현재: …" 값. 처음 값과 품목의 지금 가격·납기를 쓴다 */
function currentTexts(item: Item, initial: AdjustItemForm, policy: Policy) {
  return {
    material: initial.materialCode
      ? materialNameOf(policy, initial.materialCode)
      : '정해지지 않음',
    finishes:
      initial.finishCodes.length > 0
        ? initial.finishCodes
            .map((code) => finishNameOf(policy, code))
            .join(', ')
        : '없음',
    layer: initial.layerHeightMm ? `${initial.layerHeightMm}mm` : '기본 두께',
    price: currentPriceText(item),
    quantity: initial.quantity ? `${initial.quantity}개` : '정해지지 않음',
    leadTime:
      item.leadTimeBusinessDays === null
        ? '미정'
        : `${item.leadTimeBusinessDays}영업일`,
    orientation: initial.orientation
      ? orientationLabel(initial.orientation)
      : '미정',
  };
}

const choiceClassName =
  'inline-flex min-h-11 items-center gap-2 rounded-button border border-input bg-background px-3.5 text-label';

type Props = {
  item: Item;
  policy: Policy;
  form: AdjustItemForm;
  /** 처음 값. "현재 값" 안내와 바뀐 칸 표시의 기준 */
  initial: AdjustItemForm;
  kind: AdjustItemKind;
  /** 화면에 보일 입력 오류. 제출하기 전에는 비어 있다 */
  errors: AdjustItemErrors;
  /** 서버가 이 품목을 거절했다 */
  serverRejected: boolean;
  disabled: boolean;
  onChange: (next: AdjustItemForm) => void;
  onReset: () => void;
};

/**
 * 조정 대화상자의 품목 한 개. 칸마다 "현재 값"을 보여 주고 바뀐 칸에 표시한다.
 * 계산하지 못한 품목은 옵션·단가·납기·출력 방향이 필수이고, 계산한 품목은 납기·방향을 엔진이 정해 입력 칸을 두지 않는다.
 */
export function ReviewAdjustItem({
  item,
  policy,
  form,
  initial,
  kind,
  errors,
  serverRejected,
  disabled,
  onChange,
  onReset,
}: Readonly<Props>) {
  const changed = changedFields(form, initial);
  const is = (field: AdjustField) => changed.includes(field);
  const patch = (next: Partial<AdjustItemForm>) =>
    onChange({ ...form, ...next });

  const materials = activeMaterials(policy);
  const materialName = (code: string) => materialNameOf(policy, code);
  const finishName = (code: string) => finishNameOf(policy, code);
  const finishes = selectableFinishes(policy, form.materialCode);
  const selectableCodes = new Set(finishes.map((f) => f.code));
  // 고른 값이 지금은 못 쓰는 것이어도 체크된 채 보여, 운영자가 알아보고 풀 수 있게 한다
  const unavailable = form.finishCodes.filter(
    (code) => !selectableCodes.has(code),
  );
  const heights = selectableLayerHeights(policy, form.materialCode);
  const heightTexts = heights.map(String);
  const required = requiredFinishes(policy);
  const materialMissing =
    form.materialCode !== '' &&
    !materials.some((m) => m.code === form.materialCode);

  const current = currentTexts(item, initial, policy);

  return (
    <li
      aria-label={`품목 ${item.itemNo} 조정`}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h4 className="text-body font-bold wrap-anywhere">
            품목 {item.itemNo}
            {item.file.name ? ` · ${item.file.name}` : ''}
          </h4>
          {kind.manual && <Badge tone="warning">직접 입력 필요</Badge>}
          {changed.length > 0 && <Badge tone="info">변경됨</Badge>}
        </div>
        <Button
          size="sm"
          variant="quiet"
          onClick={onReset}
          disabled={disabled || changed.length === 0}
        >
          <RotateCcw aria-hidden="true" />
          원래대로
        </Button>
      </div>

      {kind.manual && (
        <p className="text-caption text-muted-foreground">
          자동으로 계산하지 못한 품목이라 옵션·단가·납기·출력 방향을 모두 정해야
          해요.
        </p>
      )}
      {kind.needsOptions && (
        <p className="text-caption text-muted-foreground wrap-anywhere">
          고객이 적은 요청
          {item.requestedMaterialText
            ? ` · 재질 “${item.requestedMaterialText}”`
            : ''}
          {item.requestedFinishText
            ? ` · 후공정 “${item.requestedFinishText}”`
            : ''}
          . 옵션을 확인해 정해주세요. 정하면 요청 원문은 지워져요.
        </p>
      )}
      {serverRejected && (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-label text-danger"
        >
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          서버가 이 품목을 받아들이지 않았어요. 위 안내를 확인해주세요.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={<Label changed={is('materialCode')}>재질</Label>}
          description={`현재: ${current.material}`}
          error={errors.materialCode}
        >
          <NativeSelect
            value={form.materialCode}
            disabled={disabled}
            onChange={(event) =>
              onChange(changeMaterial(form, policy, event.target.value))
            }
          >
            {form.materialCode === '' && (
              <NativeSelectOption value="">재질 선택</NativeSelectOption>
            )}
            {materialMissing && (
              <NativeSelectOption value={form.materialCode} disabled>
                {materialName(form.materialCode)} (지금은 쓸 수 없음)
              </NativeSelectOption>
            )}
            {materials.map((material) => (
              <NativeSelectOption key={material.code} value={material.code}>
                {material.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field
          label={<Label changed={is('quantity')}>수량</Label>}
          description={`현재: ${current.quantity}`}
          error={errors.quantity}
        >
          <Input
            inputMode="numeric"
            value={form.quantity}
            disabled={disabled}
            onChange={(event) => patch({ quantity: event.target.value })}
          />
        </Field>
        <Field
          label={<Label changed={is('layerHeightMm')}>레이어 두께</Label>}
          description={`현재: ${current.layer} · 재질과 장비가 함께 지원하는 두께만 고를 수 있어요.`}
          error={errors.layerHeightMm}
        >
          <NativeSelect
            value={form.layerHeightMm}
            disabled={disabled || form.materialCode === ''}
            onChange={(event) => patch({ layerHeightMm: event.target.value })}
          >
            <NativeSelectOption value="">기본 두께</NativeSelectOption>
            {form.layerHeightMm !== '' &&
              !heightTexts.includes(form.layerHeightMm) && (
                <NativeSelectOption value={form.layerHeightMm} disabled>
                  {form.layerHeightMm}mm (지원하지 않음)
                </NativeSelectOption>
              )}
            {heights.map((height) => (
              <NativeSelectOption key={height} value={String(height)}>
                {height}mm
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field
          label={
            <Label changed={is('unitPrice')}>
              단가 (개당){kind.manual ? '' : ' · 선택'}
            </Label>
          }
          description={`현재: ${current.price} · ${
            kind.manual
              ? '수량 할인 없이 이 단가로 계산해요.'
              : '비워 두면 엔진이 계산한 단가를 써요. 입력하면 수동 단가가 돼요.'
          }`}
          error={errors.unitPrice}
        >
          <Input
            inputMode="numeric"
            value={form.unitPrice}
            disabled={disabled}
            placeholder={kind.manual ? undefined : '엔진 계산'}
            onChange={(event) => patch({ unitPrice: event.target.value })}
          />
        </Field>
        {kind.manual && (
          <>
            <Field
              label={
                <Label changed={is('leadTimeBusinessDays')}>
                  납기 (영업일)
                </Label>
              }
              description={`현재: ${current.leadTime}`}
              error={errors.leadTimeBusinessDays}
            >
              <Input
                inputMode="numeric"
                value={form.leadTimeBusinessDays}
                disabled={disabled}
                onChange={(event) =>
                  patch({ leadTimeBusinessDays: event.target.value })
                }
              />
            </Field>
            <Field
              label={<Label changed={is('orientation')}>출력 방향</Label>}
              description={`현재: ${current.orientation}`}
              error={errors.orientation}
            >
              <NativeSelect
                value={form.orientation}
                disabled={disabled}
                onChange={(event) =>
                  patch({
                    orientation: event.target
                      .value as AdjustItemForm['orientation'],
                  })
                }
              >
                {form.orientation === '' && (
                  <NativeSelectOption value="">
                    출력 방향 선택
                  </NativeSelectOption>
                )}
                {ADJUST_ORIENTATIONS.map((orientation) => (
                  <NativeSelectOption key={orientation} value={orientation}>
                    {orientationLabel(orientation)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          </>
        )}
      </div>

      <fieldset className="grid gap-2" disabled={disabled}>
        <legend className="mb-1 flex flex-wrap items-center gap-1.5 text-label font-semibold">
          <Label changed={is('finishCodes')}>후공정</Label>
        </legend>
        {form.materialCode === '' ? (
          <p className="text-caption text-muted-foreground">
            재질을 고르면 선택할 수 있는 후공정이 나와요.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {finishes.length === 0 && unavailable.length === 0 && (
              <p className="text-caption text-muted-foreground">
                이 재질에서 고를 수 있는 후공정이 없어요.
              </p>
            )}
            {[...finishes.map((f) => f.code), ...unavailable].map((code) => {
              const blocked = !selectableCodes.has(code);
              return (
                <label key={code} className={choiceClassName}>
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={form.finishCodes.includes(code)}
                    // 못 쓰는 후공정은 해제만 할 수 있다
                    disabled={blocked && !form.finishCodes.includes(code)}
                    onChange={(event) =>
                      patch({
                        finishCodes: event.target.checked
                          ? [...form.finishCodes, code]
                          : form.finishCodes.filter((c) => c !== code),
                      })
                    }
                  />
                  {finishName(code)}
                  {blocked && ' (쓸 수 없음)'}
                </label>
              );
            })}
          </div>
        )}
        {required.length > 0 && (
          <p className="text-caption text-muted-foreground">
            {required.map((f) => f.name).join(' · ')}는 항상 들어가요.
          </p>
        )}
        <p className="text-caption text-muted-foreground">
          현재: {current.finishes}
        </p>
        {errors.finishCodes && (
          <p className="flex items-start gap-1.5 text-label text-danger">
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            {errors.finishCodes}
          </p>
        )}
      </fieldset>
    </li>
  );
}
