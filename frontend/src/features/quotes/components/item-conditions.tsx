'use client';

import { useEffect, useEffectEvent, useId, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { cn } from '@/lib/utils';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import { tomorrow } from '../utils/due-date';
import {
  HIGH_PRECISION_MM,
  materialLabel,
  patchForMaterial,
} from '../utils/item-options';

/** 수량 범위 (docs/quote-api-guide.md "수량 1~10,000") */
const MIN_QUANTITY = 1;
const MAX_QUANTITY = 10_000;
/** 입력을 멈추고 이만큼 지나면 저장한다 */
const QUANTITY_SAVE_DELAY_MS = 500;

// 고르는 칸 공통 모양: 고르면 파란 테두리 (와이어프레임 02 재질 카드 · 후처리 칩)
const choiceClassName =
  'cursor-pointer border border-input bg-background transition-colors hover:bg-secondary has-checked:border-primary has-checked:bg-info-bg has-focus-visible:ring-3 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-60';

type ItemConditionsProps = {
  item: DraftQuoteItem;
  materials: Material[];
  finishes: Finish[];
  dueDate: string | null;
  onChange: (patch: ItemOptionsPatch) => void;
  onDueDateChange: (date: string | null) => void;
  /** 파일이 둘 이상일 때만: 지금 조건을 모든 파일에 (docs/screens.md 5장 6번) */
  onApplyToAll?: () => void;
  /** 모든 파일이 이미 이 조건이다. 적용 버튼을 끈다 */
  appliedToAll?: boolean;
  disabled?: boolean;
};

/**
 * 고른 파일의 제작 조건 (와이어프레임 02 "어떻게 제작할까요?").
 * 칸 번호는 쓰지 않고(5장 5번), 재질 카드에 금액을 보이지 않는다(5장 7번). AI 제안 · 되물음은 위 AiRequest, 용도는 P1
 */
export function ItemConditions({
  item,
  materials,
  finishes,
  dueDate,
  onChange,
  onDueDateChange,
  onApplyToAll,
  appliedToAll = false,
  disabled = false,
}: Readonly<ItemConditionsProps>) {
  const { options } = item;
  const materialName = useId();
  const material = materials.find((m) => m.code === options.materialCode);
  const required = finishes.filter((f) => f.required);
  const optional = finishes.filter((f) => !f.required);

  const toggleFinish = (code: string, checked: boolean) =>
    onChange({
      finishCodes: checked
        ? [...options.finishCodes, code]
        : options.finishCodes.filter((c) => c !== code),
    });

  return (
    <div className="grid gap-6">
      {onApplyToAll && (
        // 파일이 여럿이면 어느 파일의 조건인지 이름을 두고, 그 조건을 옮기는 버튼을 같은 줄 오른쪽에 둔다
        <div className="flex items-center gap-3">
          <MiddleTruncate
            text={item.file.name}
            className="min-w-0 flex-1 font-mono text-label font-semibold"
          />
          <Button onClick={onApplyToAll} disabled={disabled || appliedToAll}>
            모든 파일에 적용
          </Button>
        </div>
      )}

      <fieldset className="grid gap-3" disabled={disabled}>
        <legend className="mb-3 flex items-center gap-2 text-title font-semibold">
          재질
          {!material && (
            <Badge tone="warning" icon={null}>
              골라주세요
            </Badge>
          )}
        </legend>
        {/* 칸 폭이 넉넉하면 4열(재질 7개가 4 + 3으로 고르게 찬다). 조건이 오른쪽 좁은 칸에 있는 lg는 3열.
            오른쪽 칸(lg · xl)은 카드가 좁아 사이 · 안 여백을 줄여 "스탠다드 그레이"까지 이름이 한 줄에 들게 한다 */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4 xl:gap-1.5">
          {materials.map((m) => {
            const { main, sub } = materialLabel(m.name);
            return (
              <label
                key={m.code}
                className={cn(
                  choiceClassName,
                  'flex min-h-16 flex-col justify-center rounded-card px-3 py-2 text-label font-semibold lg:px-2.5 xl:px-2',
                )}
              >
                <input
                  type="radio"
                  name={materialName}
                  value={m.code}
                  checked={m.code === options.materialCode}
                  onChange={() => onChange(patchForMaterial(m, options))}
                  // 두 줄로 나눠 보여도 화면 읽기 프로그램은 원래 이름 그대로 읽는다
                  aria-label={m.name}
                  className="sr-only"
                />
                <span aria-hidden="true">{main}</span>
                {sub && (
                  <span
                    aria-hidden="true"
                    className="text-caption font-normal text-muted-foreground"
                  >
                    {sub}
                  </span>
                )}
              </label>
            );
          })}
        </div>
        {material?.layerHeightsMm.includes(HIGH_PRECISION_MM) && (
          <label
            className={cn(
              choiceClassName,
              'inline-flex min-h-11 items-center gap-2 justify-self-start rounded-button px-3.5 text-label',
            )}
          >
            <input
              type="checkbox"
              checked={options.layerHeightMm === HIGH_PRECISION_MM}
              onChange={(event) =>
                onChange({
                  layerHeightMm: event.currentTarget.checked
                    ? HIGH_PRECISION_MM
                    : null,
                })
              }
              className="size-4 accent-primary"
            />
            고정밀 출력 (0.05mm 적층)
          </label>
        )}
      </fieldset>

      {/* 두 칸 제목이 같은 줄에 서게 위에 맞춘다 (늘이면 설명이 있는 수령일 높이에 수량 칸이 벌어진다) */}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <QuantityField
          key={item.itemNo}
          value={options.quantity}
          onCommit={(quantity) => onChange({ quantity })}
          disabled={disabled}
        />
        <DueDateField
          value={dueDate}
          onCommit={onDueDateChange}
          disabled={disabled}
        />
      </div>

      <fieldset className="grid gap-3" disabled={disabled}>
        <legend className="mb-3 flex flex-wrap items-baseline gap-x-2 text-title font-semibold">
          후처리
          {required.length > 0 && (
            <span className="text-label font-normal text-muted-foreground">
              {required.map((f) => f.name).join(' · ')}는 기본
            </span>
          )}
        </legend>
        {/* 늘 들어가는 후처리는 제목 옆 안내로만 알린다 (고를 수 없는 칩을 두면 같은 말을 두 번 한다) */}
        <div className="flex flex-wrap gap-2">
          {optional.map((finish) =>
            !material || material.finishes.includes(finish.code) ? (
              <label
                key={finish.code}
                className={cn(
                  choiceClassName,
                  'inline-flex min-h-11 items-center gap-2 rounded-button px-3.5 text-label',
                )}
              >
                <input
                  type="checkbox"
                  checked={options.finishCodes.includes(finish.code)}
                  onChange={(event) =>
                    toggleFinish(finish.code, event.currentTarget.checked)
                  }
                  className="size-4 accent-primary"
                />
                {finish.name}
                {finish.leadTimeAddDays > 0 && ` +${finish.leadTimeAddDays}일`}
              </label>
            ) : (
              // 고른 재질에는 쓸 수 없는 후처리 (와이어프레임 휴대폰 "투명 코팅 불가")
              <span
                key={finish.code}
                className="inline-flex min-h-11 items-center rounded-button border border-dashed border-input px-3.5 text-label text-muted-foreground"
              >
                {finish.name} 불가
              </span>
            ),
          )}
        </div>
      </fieldset>
    </div>
  );
}

type QuantityFieldProps = {
  value: number | null;
  onCommit: (quantity: number) => void;
  disabled: boolean;
};

/**
 * 수량: − · 입력 · + (와이어프레임 02). 범위를 벗어나면 저장하지 않고 알린다.
 * 입력은 멈추면(debounce) 또는 입력란을 떠나면 저장하고, −/+는 바로 저장한다.
 * 그래서 견적 받기 · 같은 조건 적용을 누르기 전에 고친 수량이 저장 중으로 잡힌다
 */
function QuantityField({
  value,
  onCommit,
  disabled,
}: Readonly<QuantityFieldProps>) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // 서버 값이 바뀌면(저장 실패로 되돌아감 등) 입력란도 그 값으로 맞춘다
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value === null ? '' : String(value));
  }
  const commit = useEffectEvent((quantity: number) => onCommit(quantity));
  const parsed = Number(text);
  const valid =
    text !== '' &&
    Number.isInteger(parsed) &&
    parsed >= MIN_QUANTITY &&
    parsed <= MAX_QUANTITY;
  const dirty = valid && parsed !== value;

  // 입력을 멈추고 잠시 뒤 저장한다 (docs/quote-api-guide.md "옵션 변경 요청에 debounce").
  // 화면이 다시 그려져도(분석 상태 확인 등) 타이머가 다시 시작되지 않게 값이 바뀔 때만 건다
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => commit(parsed), QUANTITY_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dirty, parsed]);

  const flush = () => {
    if (dirty) onCommit(parsed);
  };
  const step = (delta: number) => {
    const base = valid ? parsed : (value ?? MIN_QUANTITY);
    const next = Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, base + delta));
    setText(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <Field
      label="수량"
      error={
        text !== '' && !valid
          ? `${MIN_QUANTITY} ~ ${MAX_QUANTITY.toLocaleString('ko-KR')}개로 적어주세요`
          : undefined
      }
    >
      <QuantityInput
        text={text}
        onText={setText}
        onStep={step}
        onBlur={flush}
        disabled={disabled}
      />
    </Field>
  );
}

type DueDateFieldProps = {
  value: string | null;
  onCommit: (date: string | null) => void;
  disabled: boolean;
};

/**
 * 희망 수령일. 날짜를 키보드로 칠 때 생기는 중간 값(0002년 등)을 보내지 않도록 입력란을 떠날 때 저장하고,
 * 내일 이전 날짜는 저장하지 않고 알린다 (min 속성은 직접 친 날짜를 막지 못함)
 */
function DueDateField({
  value,
  onCommit,
  disabled,
}: Readonly<DueDateFieldProps>) {
  const [text, setText] = useState(value ?? '');
  const [shown, setShown] = useState(value);
  const [touched, setTouched] = useState(false);
  if (value !== shown) {
    setShown(value);
    setText(value ?? '');
  }
  const min = tomorrow();
  const valid = text === '' || text >= min;
  const save = () => {
    setTouched(true);
    const next = text || null;
    if (valid && next !== value) onCommit(next);
  };

  return (
    <Field
      label="희망 수령일"
      description="실제 일정은 조건 확인 후 안내해요"
      error={touched && !valid ? `${min} 이후 날짜를 골라주세요` : undefined}
    >
      <Input
        type="date"
        min={min}
        value={text}
        onChange={(event) => {
          setTouched(false);
          setText(event.currentTarget.value);
        }}
        onBlur={save}
        disabled={disabled}
      />
    </Field>
  );
}

/** Field 안의 Input이 Field의 id · 설명 연결을 받는다 (field.tsx) */
function QuantityInput({
  text,
  onText,
  onStep,
  onBlur,
  disabled,
}: Readonly<{
  text: string;
  onText: (text: string) => void;
  onStep: (delta: number) => void;
  onBlur: () => void;
  disabled: boolean;
}>) {
  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="icon"
        aria-label="수량 줄이기"
        onClick={() => onStep(-1)}
        disabled={disabled}
      >
        <Minus aria-hidden="true" />
      </Button>
      <Input
        type="number"
        inputMode="numeric"
        min={MIN_QUANTITY}
        max={MAX_QUANTITY}
        value={text}
        onChange={(event) => onText(event.currentTarget.value)}
        onBlur={onBlur}
        disabled={disabled}
        className="w-24 text-center tabular-nums"
      />
      <Button
        size="icon"
        aria-label="수량 늘리기"
        onClick={() => onStep(1)}
        disabled={disabled}
      >
        <Plus aria-hidden="true" />
      </Button>
      <span className="text-label text-muted-foreground">개</span>
    </div>
  );
}
