'use client';

import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  type ReactNode,
} from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import { choiceClassName } from '@/components/chat/choice-chips';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { formatDate } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { Finish, Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import { tomorrow } from '../utils/due-date';
import {
  HIGH_PRECISION_LABEL,
  HIGH_PRECISION_MM,
  MAX_QUANTITY,
  MIN_QUANTITY,
  QUANTITY_RANGE_ERROR,
  materialLabel,
  parseQuantity,
  patchForMaterial,
} from '../utils/item-options';

// 02 제작 조건(ItemConditions)과 05-2 조건 바꾸기(ConditionChangeDialog)가 함께 쓰는 재질 · 수량 · 후처리 · 희망 수령일 칸

/** 입력을 멈추고 이만큼 지나면 저장한다 */
const QUANTITY_SAVE_DELAY_MS = 500;

/** 고르는 품목 옵션. 05 견적서 품목 옵션도 같은 모양이다 */
type Options = DraftQuoteItem['options'];

/** 고르는 카드 (재질 · 02 출력 방식). 이름 아래 작은 글을 둘 수 있다 */
export const choiceCardClassName = cn(
  choiceClassName,
  'flex min-h-16 flex-col justify-center rounded-card px-3 py-2 text-label font-semibold',
);

type MaterialFieldProps = {
  materials: Material[];
  options: Options;
  onChange: (patch: ItemOptionsPatch) => void;
  disabled?: boolean;
  /** 재질 카드 칸 수. 기본은 02 오른쪽 조건 칸 폭에 맞춘다 */
  cardsClassName?: string;
  /** 고정밀 출력을 재질 카드 아래에 둔다. 05-2는 수량 옆에 따로 둔다(PrecisionField) */
  withPrecision?: boolean;
  /** 제목 옆 표시 (02 'AI가 채운 칸' 추천, docs/screens.md 5장 46번) */
  badge?: ReactNode;
  /** 고정밀 출력 글 옆 표시 */
  precisionBadge?: ReactNode;
};

/** 재질 카드와 고정밀 출력. 재질을 바꾸면 그 재질에서 못 쓰는 후처리 · 적층 두께를 함께 뺀다 */
export function MaterialField({
  materials,
  options,
  onChange,
  disabled = false,
  // 칸 폭이 넉넉하면 4열(재질 7개가 4 + 3으로 고르게 찬다). 02 조건이 오른쪽 탭(폭 28.75rem)에 들어가는 lg부터는 3열이라
  // "스탠다드 그레이"까지 이름이 한 줄에 든다
  cardsClassName = 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-3',
  withPrecision = true,
  badge,
  precisionBadge,
}: Readonly<MaterialFieldProps>) {
  const materialName = useId();
  const material = materials.find((m) => m.code === options.materialCode);
  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <legend className="mb-3 flex items-center gap-2 text-title font-semibold">
        재질
        {!material && (
          <Badge tone="warning" icon={null}>
            골라주세요
          </Badge>
        )}
        {badge}
      </legend>
      <div className={cn('grid gap-2', cardsClassName)}>
        {materials.map((m) => {
          const { main, sub } = materialLabel(m.name);
          return (
            <label key={m.code} className={choiceCardClassName}>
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
      {withPrecision && (
        <PrecisionField
          materials={materials}
          options={options}
          onChange={onChange}
          badge={precisionBadge}
        />
      )}
    </fieldset>
  );
}

/** 고정밀 출력(0.05mm 적층). 고른 재질이 지원할 때만 보인다. 이름에 수치 대신 결과를 말하는 글을 붙인다 (docs/ui-rules.md 2.18) */
export function PrecisionField({
  materials,
  options,
  onChange,
  disabled = false,
  badge,
  describe = true,
}: Readonly<{
  materials: Material[];
  options: Options;
  onChange: (patch: ItemOptionsPatch) => void;
  disabled?: boolean;
  /** 글 옆 표시 (02 '추천') */
  badge?: ReactNode;
  /** 이름 아래 결과 설명. 05-2처럼 수량 칸 옆 한 줄에 둘 때는 끈다 */
  describe?: boolean;
}>) {
  const hintId = useId();
  const material = materials.find((m) => m.code === options.materialCode);
  if (!material?.layerHeightsMm.includes(HIGH_PRECISION_MM)) return null;
  return (
    <fieldset className="grid gap-2 border-t border-border pt-3">
      <legend className="float-left w-full text-caption font-semibold text-muted-foreground">
        추가 옵션
      </legend>
      <label
        className={cn(
          choiceClassName,
          'inline-flex min-h-11 items-center gap-2 justify-self-start px-3.5 text-label',
          describe ? 'rounded-card py-2' : 'rounded-button',
        )}
      >
        <Checkbox
          focusRing={false}
          aria-describedby={describe ? hintId : undefined}
          checked={options.layerHeightMm === HIGH_PRECISION_MM}
          onChange={(event) =>
            onChange({
              layerHeightMm: event.currentTarget.checked
                ? HIGH_PRECISION_MM
                : null,
            })
          }
          disabled={disabled}
        />
        <span className="grid">
          <span className="flex items-center gap-2">
            {HIGH_PRECISION_LABEL}
            {badge}
          </span>
          {describe && (
            <span id={hintId} className="text-caption text-muted-foreground">
              0.05mm로 얇게 쌓아 표면이 더 매끈해요
            </span>
          )}
        </span>
      </label>
    </fieldset>
  );
}

type FinishFieldProps = {
  materials: Material[];
  finishes: Finish[];
  options: Options;
  onChange: (patch: ItemOptionsPatch) => void;
  disabled?: boolean;
  /** 제목 옆 표시 (02 '추천') */
  badge?: ReactNode;
};

/** 받침이 있으면 '은', 없으면 '는' (한글이 아니면 '는') */
function topicParticle(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 !== 0 ? '은' : '는';
}

/**
 * 후처리 칩. 체크박스 없이 칩 자체를 눌러 켜고 끈다(재질 칩과 같은 모양 · 고르면 파란 테두리와 ✓, 2.18).
 * 보이는 높이는 36px, 누르는 영역은 위아래로 넓혀 44px를 지킨다.
 * 고른 재질에서 못 쓰는 후처리는 칩을 빼고, 아래에 다른 재질에서 고를 수 있다고 한 줄로 알린다.
 * 고를 수 없는 칩을 두면 눌러도 되는 것처럼 보이고 '불가'는 부정형이다 (docs/ui-rules.md 2.8)
 */
export function FinishField({
  materials,
  finishes,
  options,
  onChange,
  disabled = false,
  badge,
}: Readonly<FinishFieldProps>) {
  const material = materials.find((m) => m.code === options.materialCode);
  const required = finishes.filter((f) => f.required);
  const optional = finishes.filter((f) => !f.required);
  const usable = (finish: Finish) =>
    !material || material.finishes.includes(finish.code);
  const elsewhere = optional
    .filter((finish) => !usable(finish))
    .map((finish) => finish.name);

  const toggleFinish = (code: string, checked: boolean) =>
    onChange({
      finishCodes: checked
        ? [...options.finishCodes, code]
        : options.finishCodes.filter((c) => c !== code),
    });

  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <legend className="mb-3 flex flex-wrap items-baseline gap-x-2 text-title font-semibold">
        후처리
        {badge}
        {required.length > 0 && (
          <span className="text-label font-normal text-muted-foreground">
            {required.map((f) => f.name).join(' · ')}는 기본
          </span>
        )}
      </legend>
      {/* 늘 들어가는 후처리는 제목 옆 안내로만 알린다 (고를 수 없는 칩을 두면 같은 말을 두 번 한다) */}
      <div className="flex flex-wrap gap-2">
        {optional.filter(usable).map((finish) => (
          <label
            key={finish.code}
            className={cn(
              choiceClassName,
              'relative inline-flex min-h-9 items-center gap-1.5 rounded-card px-3.5 text-label font-semibold after:absolute after:inset-x-0 after:-inset-y-1.25',
            )}
          >
            <input
              type="checkbox"
              checked={options.finishCodes.includes(finish.code)}
              onChange={(event) =>
                toggleFinish(finish.code, event.currentTarget.checked)
              }
              // 칩 안 글이 여러 조각이라 이름을 한 줄로 준다 (예: '도색 +2일')
              aria-label={
                finish.leadTimeAddDays > 0
                  ? `${finish.name} +${finish.leadTimeAddDays}일`
                  : finish.name
              }
              className="peer sr-only"
            />
            <Check
              aria-hidden="true"
              className="hidden size-4 text-primary peer-checked:block"
            />
            {finish.name}
            {finish.leadTimeAddDays > 0 && (
              <span className="font-normal text-muted-foreground">
                +{finish.leadTimeAddDays}일
              </span>
            )}
          </label>
        ))}
      </div>
      {elsewhere.length > 0 && (
        <p className="text-caption text-muted-foreground">
          {elsewhere.join(' · ')}
          {topicParticle(elsewhere.at(-1)!)} 다른 재질에서 고를 수 있어요
        </p>
      )}
    </fieldset>
  );
}

type QuantityFieldProps = {
  value: number | null;
  onCommit: (quantity: number) => void;
  disabled: boolean;
  /** 제목 옆 표시 (02 '추천') */
  badge?: ReactNode;
};

/**
 * 수량: − · 입력 · +를 테두리 하나로 묶은 칸(와이어프레임 02). 숫자 칸의 브라우저 위아래 화살표는 숨긴다(− · +와 같은 일을 두 번 둔다).
 * 범위를 벗어나면 저장하지 않고 알린다.
 * 입력은 멈추면(debounce) 또는 입력란을 떠나면 저장하고, −/+는 바로 저장한다.
 * 그래서 견적 받기 · 같은 조건 적용을 누르기 전에 고친 수량이 저장 중으로 잡힌다
 */
export function QuantityField({
  value,
  onCommit,
  disabled,
  badge,
}: Readonly<QuantityFieldProps>) {
  const [text, setText] = useState(value === null ? '' : String(value));
  // 서버 값이 바뀌면(저장 실패로 되돌아감 등) 입력란도 그 값으로 맞춘다
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value === null ? '' : String(value));
  }
  const commit = useEffectEvent((quantity: number) => onCommit(quantity));
  const quantity = parseQuantity(text);
  const valid = quantity !== null;
  const parsed = quantity ?? Number.NaN;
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
    const base = valid ? parsed : value;
    // 수량이 아직 없으면 − · + 모두 1에서 시작한다 (빈 칸에서 +가 2로 건너뛰지 않게, 2026-11-10 QA)
    const next =
      base === null
        ? MIN_QUANTITY
        : Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, base + delta));
    setText(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <Field
      label={<>수량{badge}</>}
      // 치는 동안 바로 저장하는 칸이라 오류를 바로 읽는다 (docs/ui-rules.md 10.4)
      announceError
      error={text !== '' && !valid ? QUANTITY_RANGE_ERROR : undefined}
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
  /**
   * 02 제작 조건: 지금 조건의 예상 납기(모르면 null). 넘기면 칸 아래 안내 문구 대신 예상 납기를 적는다 (2026-11-13 QA 85번).
   * 05-2처럼 넘기지 않으면 안내 문구 그대로
   */
  expected?: string | null;
  onCommit: (date: string | null) => void;
  /** 제목 옆 표시 (02 '추천') */
  badge?: ReactNode;
  disabled: boolean;
};

/**
 * 희망 수령일(견적 하나에 하나). 02는 고르면 바로 저장하고, 05-2는 새 견적 받기 때 함께 보낸다. 내일 이전 날은 달력에서 고를 수 없다
 */
export function DueDateField({
  value,
  expected,
  onCommit,
  badge,
  disabled,
}: Readonly<DueDateFieldProps>) {
  const min = tomorrow();
  // 달력은 내일부터 고를 수 있어 앞날은 고를 수 없다. 예전에 저장한 날이 지났으면 알린다
  const past = value !== null && value < min;
  // 02는 예상 납기를 적는다(모르면 비움). 05-2는 빈칸이면 고를 날이 없을 때 비워도 되는지 알 수 없어 그때만 알린다
  let description: ReactNode =
    value === null
      ? '비워 두면 가장 빠르게 만들어요'
      : '실제 일정은 조건 확인 후 안내해요';
  if (expected !== undefined)
    description = expected && (
      <span className="font-semibold text-foreground tabular-nums">
        예상 납기 {formatDate(expected)}
      </span>
    );
  return (
    <Field
      label={<>희망 수령일{badge}</>}
      description={description}
      // 고르면 바로 반영하는 칸이라 오류를 바로 읽는다 (docs/ui-rules.md 10.4)
      announceError
      error={past ? `${min} 이후 날짜를 골라주세요` : undefined}
    >
      {/* 다른 드롭다운과 같은 떠 있는 달력 (브라우저 기본 날짜 칸은 운영체제 달력이라 모양이 달랐다).
          옆 수량 칸과 같은 36px 높이 */}
      <DatePicker
        value={value}
        min={min}
        placeholder="날짜 고르기"
        clearLabel="비우기"
        onValueChange={(next) => {
          if (next !== value) onCommit(next);
        }}
        disabled={disabled}
        className="min-h-9 py-1.5 text-label"
      />
    </Field>
  );
}

/** 수량 칸 − · + 단추: 묶음 칸 안 36px 정사각형(누르는 영역은 위아래로 넓혀 44px), 포커스 선은 제 칸 안쪽에 */
const STEP_BUTTON =
  'relative grid w-9 shrink-0 after:absolute after:inset-x-0 after:-inset-y-1 place-items-center rounded-field text-foreground transition-colors hover:bg-secondary focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent';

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
    <div className="flex items-center gap-2">
      {/* 숫자 칸에 포커스가 오면 묶음 테두리 위에 포커스 선을 겹쳐 그린다(칸 자체의 테두리 선은 끈다). − · +는 제 칸 안쪽에 그린다 */}
      <div className="flex h-9 items-stretch rounded-field border border-input bg-background has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-1 has-[input:focus-visible]:outline-(--sf-color-focus)">
        <button
          type="button"
          aria-label="수량 줄이기"
          onClick={() => onStep(-1)}
          disabled={disabled}
          className={STEP_BUTTON}
        >
          <Minus aria-hidden="true" className="size-3.5" />
        </button>
        {/* 폭은 최대 수량(10,000)의 다섯 자리가 다 보이게 숫자 폭(ch, tabular-nums라 숫자마다 같다) 5개 + 좌우 여백.
            44px 고정이면 1,000을 넘을 때 잘렸다 (2026-11-13 치형) */}
        <Input
          type="number"
          inputMode="numeric"
          min={MIN_QUANTITY}
          max={MAX_QUANTITY}
          value={text}
          onChange={(event) => onText(event.currentTarget.value)}
          onBlur={onBlur}
          disabled={disabled}
          className="min-h-0 w-[calc(5ch+1rem)] [appearance:textfield] rounded-none border-0 border-x border-input px-1 py-0 text-center tabular-nums focus-visible:border-input focus-visible:inset-ring-0 focus-visible:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          type="button"
          aria-label="수량 늘리기"
          onClick={() => onStep(1)}
          disabled={disabled}
          className={STEP_BUTTON}
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      <span className="text-label text-muted-foreground">개</span>
    </div>
  );
}
