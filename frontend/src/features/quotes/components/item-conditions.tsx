'use client';

import { useId, useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/shared/hooks/use-media-query';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import type {
  MaterialPrice,
  MaterialPriceCache,
} from '../hooks/use-material-prices';
import type { ConditionField } from '../utils/chat-reply';
import { tomorrow } from '../utils/due-date';
import {
  FinishField,
  MaterialField,
  QuantityField,
  choiceCardClassName,
} from './condition-fields';
import { MaterialRows } from './material-rows';

const NONE: ReadonlySet<ConditionField> = new Set();

type ItemConditionsProps = {
  quoteNo: string;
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
  /** AI가 채운 값이 그대로인 칸. 제목 옆에 '추천'을 붙인다 (docs/screens.md 5장 46번) */
  recommended?: ReadonlySet<ConditionField>;
  /** 휴대폰 재질 줄 금액을 부를 수 있다 (분석이 끝난 파일 · 합계 미리보기가 실패하지 않음) */
  priceable?: boolean;
  /** 휴대폰 고른 재질 줄 금액 (합계 미리보기의 이 파일 금액) */
  selectedPrice?: MaterialPrice;
  /** 휴대폰 재질 줄에서 받은 금액 (품목을 바꿔도 남게 화면이 들고 있다) */
  priceCache?: MaterialPriceCache;
  disabled?: boolean;
};

/**
 * 고른 파일의 제작 조건 (와이어프레임 v1.1 QuoteNewConditions '제작 조건' 탭).
 * 맨 위에 출력 방식(레진), 그 아래 재질 · 수량 · 희망 수령일 · 후처리.
 * 칸 번호는 쓰지 않고(5장 5번), 넓은 화면의 재질 카드에는 금액을 보이지 않는다(5장 7번). AI가 채운 칸은 제목 옆에 '추천', 용도는 P1.
 * 재질 · 수량 · 후처리 칸은 05-2 조건 바꾸기와 함께 쓴다(condition-fields.tsx).
 * 휴대폰은 재질을 금액이 붙은 라디오 세 줄 + '다른 재질 보기'로 둔다(material-rows.tsx, 5장 58번)
 */
export function ItemConditions({
  quoteNo,
  item,
  materials,
  finishes,
  dueDate,
  onChange,
  onDueDateChange,
  onApplyToAll,
  appliedToAll = false,
  recommended = NONE,
  priceable = false,
  selectedPrice,
  priceCache,
  disabled = false,
}: Readonly<ItemConditionsProps>) {
  const { options, draftOptions } = item;
  // 휴대폰에서만 재질마다 금액을 부르므로 CSS가 아니라 폭을 보고 나눈다
  const phone = useMediaQuery(PHONE_QUERY);
  const tag = (field: ConditionField) =>
    recommended.has(field) && <RecommendedBadge />;

  return (
    // 열 최소 폭을 0으로 둔다(grid-cols-1 = minmax(0, 1fr)). 열을 정하지 않으면 줄이기 전 긴 파일 이름 폭만큼 열이 늘어 탭 칸이 옆으로 넘친다
    <div className="grid grid-cols-1 gap-6">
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

      {draftOptions && (
        <PreviousOrderConditions
          options={draftOptions}
          materials={materials}
          finishes={finishes}
        />
      )}

      <PrintMethod disabled={disabled} />

      {phone ? (
        <MaterialRows
          quoteNo={quoteNo}
          item={item}
          materials={materials}
          onChange={onChange}
          priceable={priceable}
          selectedPrice={selectedPrice}
          priceCache={priceCache}
          disabled={disabled}
          badge={tag('materialCode')}
          precisionBadge={tag('layerHeightMm')}
        />
      ) : (
        <MaterialField
          materials={materials}
          options={options}
          onChange={onChange}
          disabled={disabled}
          badge={tag('materialCode')}
          precisionBadge={tag('layerHeightMm')}
        />
      )}

      {/* 두 칸 제목이 같은 줄에 서게 위에 맞춘다 (늘이면 설명이 있는 수령일 높이에 수량 칸이 벌어진다) */}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <QuantityField
          key={item.itemNo}
          value={options.quantity}
          onCommit={(quantity) => onChange({ quantity })}
          badge={tag('quantity')}
          disabled={disabled}
        />
        <DueDateField
          value={dueDate}
          onCommit={onDueDateChange}
          badge={tag('requestedDueDate')}
          disabled={disabled}
        />
      </div>

      <FinishField
        materials={materials}
        finishes={finishes}
        options={options}
        onChange={onChange}
        badge={tag('finishCodes')}
        disabled={disabled}
      />
    </div>
  );
}

function PreviousOrderConditions({
  options,
  materials,
  finishes,
}: Readonly<{
  options: NonNullable<DraftQuoteItem['draftOptions']>;
  materials: Material[];
  finishes: Finish[];
}>) {
  const material = materials.find(({ code }) => code === options.materialCode);
  const finishNames = options.finishCodes.map(
    (code) => finishes.find((finish) => finish.code === code)?.name ?? code,
  );
  const conditions = [
    material?.name ?? options.materialCode,
    options.quantity === null ? null : formatQuantity(options.quantity),
    options.layerHeightMm === null ? null : `${options.layerHeightMm}mm 적층`,
    ...finishNames,
  ];
  return (
    <div className="grid gap-1 rounded-card bg-secondary p-3 text-label">
      <p className="font-semibold">이전 주문 조건</p>
      <p className="wrap-anywhere">{conditions.filter(Boolean).join(' · ')}</p>
      <p className="text-muted-foreground">
        새 견적에는 현재 선택할 수 있는 조건만 채웠어요. 금액은 현재 정책으로
        계산돼요.
      </p>
    </div>
  );
}

/** AI가 채운 값이 그대로인 칸 표시 (와이어프레임 v1.1 '추천') */
function RecommendedBadge() {
  return (
    <Badge tone="info" icon={null}>
      추천
    </Badge>
  );
}

/**
 * 출력 방식 (docs/screens.md 5장 48번). 지금은 레진으로만 만들어 레진이 골라져 있다.
 * 필라멘트는 칸만 두고 고를 수 없게 끈다. '준비 중' 글은 붙이지 않는다 (docs/ui-rules.md 2.8). 서버에 보내지 않는다
 */
function PrintMethod({ disabled }: Readonly<{ disabled: boolean }>) {
  const name = useId();
  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <legend className="mb-3 text-title font-semibold">출력 방식</legend>
      <div className="grid grid-cols-2 gap-2">
        <label className={choiceCardClassName}>
          <input
            type="radio"
            name={name}
            value="RESIN"
            checked
            readOnly
            className="sr-only"
          />
          레진
        </label>
        <label
          className={cn(
            choiceCardClassName,
            'has-disabled:hover:bg-background',
          )}
        >
          <input
            type="radio"
            name={name}
            value="FILAMENT"
            disabled
            className="sr-only"
          />
          필라멘트
        </label>
      </div>
    </fieldset>
  );
}

type DueDateFieldProps = {
  value: string | null;
  onCommit: (date: string | null) => void;
  /** 제목 옆 표시 ('추천') */
  badge?: ReactNode;
  disabled: boolean;
};

/**
 * 희망 수령일. 날짜를 키보드로 칠 때 생기는 중간 값(0002년 등)을 보내지 않도록 입력란을 떠날 때 저장하고,
 * 내일 이전 날짜는 저장하지 않고 알린다 (min 속성은 직접 친 날짜를 막지 못함)
 */
function DueDateField({
  value,
  onCommit,
  badge,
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
      label={<>희망 수령일{badge}</>}
      description="실제 일정은 조건 확인 후 안내해요"
      // 칸을 떠나면 바로 저장하는 칸이라 오류를 바로 읽는다 (docs/ui-rules.md 10.4)
      announceError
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
