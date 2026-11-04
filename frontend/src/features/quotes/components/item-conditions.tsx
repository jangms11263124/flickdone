'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import { tomorrow } from '../utils/due-date';
import { FinishField, MaterialField, QuantityField } from './condition-fields';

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
 * 칸 번호는 쓰지 않고(5장 5번), 재질 카드에 금액을 보이지 않는다(5장 7번). AI 제안 · 되물음은 위 AiRequest, 용도는 P1.
 * 재질 · 수량 · 후처리 칸은 05-2 조건 바꾸기와 함께 쓴다(condition-fields.tsx)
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

      <MaterialField
        materials={materials}
        options={options}
        onChange={onChange}
        disabled={disabled}
      />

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

      <FinishField
        materials={materials}
        finishes={finishes}
        options={options}
        onChange={onChange}
        disabled={disabled}
      />
    </div>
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
