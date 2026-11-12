'use client';

import { useId, useState, type ReactNode } from 'react';
import { choiceClassName } from '@/components/chat/choice-chips';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import {
  choicePriceBasis,
  PRICE_WAITING_TEXT,
  type ChoicePriceContext,
} from '../hooks/use-choice-prices';
import {
  useMaterialPrices,
  type MaterialPrice,
  type MaterialPriceCache,
} from '../hooks/use-material-prices';
import { materialLabel, patchForMaterial } from '../utils/item-options';
import { choiceCardClassName, PrecisionField } from './condition-fields';

/** 금액을 부르지 않을 때 넘기는 빈 값 */
const NO_CONTEXT: ChoicePriceContext = { others: [], key: '', waiting: false };

/** 접어 둘 때 보이는 재질 줄 수 (와이어프레임 v1.1 QuoteNewMobile) */
export const FOLDED_MATERIALS = 3;

/**
 * 접어 둘 때 보일 재질: 목록 앞에서부터 세 개, 고른 재질이 그 밖이면 셋째 자리를 고른 재질로 바꾼다.
 * 목록 순서는 그대로 둔다 (서버가 추천 재질을 주지 않아 고른 재질만 앞세운다)
 */
export function foldedMaterials(
  materials: Material[],
  selectedCode: string | null,
): Material[] {
  const shown = materials.slice(0, FOLDED_MATERIALS);
  const selected = materials.find((m) => m.code === selectedCode);
  if (!selected || shown.includes(selected)) return shown;
  return [...shown.slice(0, FOLDED_MATERIALS - 1), selected];
}

type MaterialRowsProps = {
  quoteNo: string;
  item: DraftQuoteItem;
  materials: Material[];
  onChange: (patch: ItemOptionsPatch) => void;
  /** 재질 금액을 부를 수 있다 (분석이 끝난 파일 · 합계 미리보기가 실패하지 않음) */
  priceable: boolean;
  /** 고른 재질 줄 금액. 합계 미리보기의 합계를 쓰고 따로 부르지 않는다 */
  selectedPrice?: MaterialPrice;
  /** 재질 금액을 알아볼 때 함께 보낼 다른 품목. 없으면 금액을 부르지 않는다 */
  priceContext?: ChoicePriceContext;
  /** 받은 재질 금액 (품목을 바꿔도 남게 화면이 들고 있다) */
  priceCache?: MaterialPriceCache;
  disabled?: boolean;
  /** 제목 옆 표시 ('추천') */
  badge?: ReactNode;
  /** 고정밀 출력 글 옆 표시 */
  precisionBadge?: ReactNode;
  /**
   * 'rows'는 휴대폰 라디오 줄(금액 오른쪽), 'chips'는 데스크톱 3열 칩(이름 아래 금액).
   * 데스크톱 조건 칸은 높이가 고정이라 줄로 쌓으면 후처리 · 수량이 스크롤 아래로 밀려 칩으로 둔다 (docs/ui-rules.md 3.12 · 2.19)
   */
  layout?: 'rows' | 'chips';
  /** 제목 옆 작은 글. 02는 출력 방식(레진)을 여기에 알린다 */
  note?: string;
};

/**
 * 02 재질 칸 (와이어프레임 v1.1 QuoteNewMobile, docs/screens.md 5장 7번 · 58번): 재질 세 개와 그 재질로 만들 때의 금액,
 * '다른 재질 보기'로 나머지를 펼친다. 금액은 그 재질로 만들 때의 견적 합계(부가세 포함)라 고른 재질 금액이 아래 바 합계와 같다.
 * 고객 화면 금액은 부가세 포함으로 맞추고 파일별 부가세 전 금액은 '금액 자세히'에만 둔다 (docs/ui-rules.md 3.15, S15P31D110-330).
 * 받기 전에는 "계산 중", 못 받으면 비워 둔다.
 * 휴대폰은 라디오 줄, 데스크톱은 칩(layout). 금액을 부르는 방식 · 접기는 같다
 */
export function MaterialRows({
  quoteNo,
  item,
  materials,
  onChange,
  priceable,
  selectedPrice,
  priceContext,
  priceCache,
  disabled = false,
  badge,
  precisionBadge,
  layout = 'rows',
  note,
}: Readonly<MaterialRowsProps>) {
  const name = useId();
  const listId = useId();
  const titleId = useId();
  const basisId = useId();
  const badgesId = useId();
  const [open, setOpen] = useState(false);
  const { options } = item;
  const material = materials.find((m) => m.code === options.materialCode);
  const shown = open
    ? materials
    : foldedMaterials(materials, options.materialCode);
  // 다른 파일이 분석 중이면 합계가 곧 바뀌어 금액을 부르지 않고 기다린다고 알린다 (고른 재질 금액도 두지 않는다)
  const waiting = priceable && priceContext?.waiting === true;
  const fetched = useMaterialPrices({
    quoteNo,
    item,
    materials,
    codes: shown
      .map((m) => m.code)
      .filter((code) => !selectedPrice || code !== options.materialCode),
    enabled: priceable && priceContext !== undefined && !waiting,
    context: priceContext ?? NO_CONTEXT,
    cache: priceCache,
  });
  const priceOf = (code: string) =>
    selectedPrice && code === options.materialCode
      ? selectedPrice
      : fetched.get(code);
  const priced =
    priceable &&
    !waiting &&
    shown.some((m) => {
      const price = priceOf(m.code);
      return price !== undefined && price.kind !== 'none';
    });
  // 고른 재질의 합계. 다른 재질은 이 금액과의 차이로 보인다. 파일이 여럿이면 재질 금액이 견적 전체 합계라
  // 이 파일 금액으로 읽히기 쉬워서, 고른 재질만 합계(아래 바와 같은 값)로 두고 나머지는 바뀌는 금액을 쓴다
  const selectedEntry = material ? priceOf(material.code) : undefined;
  const base =
    priceable && !waiting && selectedEntry?.kind === 'price'
      ? selectedEntry.amount
      : null;
  // 금액 아래 기준 한 줄. 금액만으로는 무슨 금액인지 몰라 화면 읽기에서도 재질마다 설명으로 함께 읽는다
  const basisShown = priced && !!options.quantity;
  // 금액을 정하지 못한 다른 파일이 빠진 합계가 하나라도 있으면 '지금까지' 합계다 (아래 바와 같은 말)
  const partial = shown.some((m) => {
    const price = priceOf(m.code);
    return price?.kind === 'price' && price.partial;
  });

  return (
    // 제목 줄 오른쪽 '다른 재질 보기'는 legend 안에 두어 잠긴 동안에도 펼칠 수 있게 한다(첫 legend 안은 꺼지지 않는다).
    // 묶음 이름은 버튼 글을 빼고 '재질'과 배지('골라주세요' · '추천')만 읽히게 aria-labelledby로 준다
    <fieldset
      className="grid gap-3"
      disabled={disabled}
      aria-labelledby={`${titleId} ${badgesId}`}
    >
      <legend className="mb-3 flex w-full items-center gap-2 text-title font-semibold">
        <span id={titleId}>재질</span>
        {note && (
          <span className="text-label font-normal text-muted-foreground">
            {note}
          </span>
        )}
        <span id={badgesId} className="contents">
          {!material && (
            <Badge tone="warning" icon={null}>
              골라주세요
            </Badge>
          )}
          {badge}
        </span>
        {materials.length > FOLDED_MATERIALS && (
          <Button
            variant="quiet"
            size="sm"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
            className="ml-auto font-normal underline underline-offset-4"
          >
            {open ? '재질 접기' : '다른 재질 보기'}
          </Button>
        )}
      </legend>
      <div
        id={listId}
        className={cn('grid gap-2', layout === 'chips' && 'grid-cols-3')}
      >
        {shown.map((m) => {
          const selected = m.code === options.materialCode;
          const price = priced ? priceOf(m.code) : undefined;
          const priceId = `${name}-${m.code}-price`;
          const shownPrice =
            price?.kind === 'price' || price?.kind === 'loading';
          // 고른 재질 합계를 다시 계산하는 동안은 차이를 낼 수 없어 다른 재질도 '계산 중'으로 둔다(합계 ↔ 차이로 깜빡이지 않게)
          const baseLoading = !selected && selectedEntry?.kind === 'loading';
          const amount = price?.kind === 'price' && !baseLoading && (
            <span
              id={priceId}
              className={cn(
                'shrink-0 font-semibold tabular-nums',
                layout === 'chips' && 'text-label',
                selected ? 'text-primary' : 'text-muted-foreground',
              )}
            >
              {selected || base === null
                ? formatMoney(price.amount)
                : priceDiffText(price.amount - base)}
            </span>
          );
          const loading = (price?.kind === 'loading' ||
            (baseLoading && price?.kind === 'price')) && (
            <span
              id={priceId}
              className="shrink-0 text-label font-normal text-muted-foreground"
            >
              계산 중
            </span>
          );
          const radio = (
            <input
              type="radio"
              name={name}
              value={m.code}
              checked={selected}
              onChange={() => onChange(patchForMaterial(m, options))}
              // 칩은 이름을 두 줄로 나눠 보여도 원래 이름으로 읽고, 금액 · 기준은 설명으로 읽는다(재질 카드와 같은 이름).
              // 줄은 이름 · 금액이 글자 그대로 이름이 되고 기준만 설명으로 읽는다
              aria-describedby={
                [
                  layout === 'chips' && shownPrice ? priceId : null,
                  basisShown ? basisId : null,
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              {...(layout === 'chips' && { 'aria-label': m.name })}
              className={
                layout === 'chips'
                  ? 'sr-only'
                  : 'size-4 shrink-0 accent-primary'
              }
            />
          );
          if (layout === 'chips') {
            // 긴 이름은 두 줄로 나눠 보이고(재질 카드와 같다), 이름 · 금액은 한 덩어리로 읽힌다
            const { main, sub } = materialLabel(m.name);
            // 금액 줄이 없으면(다른 파일 분석을 기다림 · 금액을 못 받음) 빈 자리를 남기지 않고 칩을 낮춘다.
            // '계산 중'은 곧 금액으로 바뀌어 높이가 출렁이지 않게 자리를 그대로 둔다
            const oneLine = !amount && !loading && !sub;
            return (
              <label
                key={m.code}
                // 이름 · 금액 두 줄에 맞춘 52px. 금액 줄이 없으면 48px
                className={cn(
                  choiceCardClassName,
                  'min-h-13 py-1.5',
                  oneLine && 'min-h-12',
                )}
              >
                {radio}
                <span aria-hidden="true">{main}</span>
                {sub && (
                  <span
                    aria-hidden="true"
                    className="text-caption font-normal text-muted-foreground"
                  >
                    {sub}
                  </span>
                )}
                {amount}
                {loading}
              </label>
            );
          }
          return (
            <label
              key={m.code}
              className={cn(
                choiceClassName,
                'flex min-h-12 items-center gap-3 rounded-card px-4 text-body',
              )}
            >
              {radio}
              <span className="min-w-0 flex-1 font-semibold">{m.name}</span>
              {amount}
              {loading}
            </label>
          );
        })}
      </div>
      {waiting && (
        <p className="text-caption text-muted-foreground">
          {PRICE_WAITING_TEXT}
        </p>
      )}
      {/* 금액 기준은 화면에 쓰지 않는다: 고른 재질 금액은 아래 바 합계와 같고, 다른 재질은 + · −로 차이임이 보이며,
          부가세 포함은 아래 바에 있다. 화면 읽기에서는 재질마다 설명으로 함께 읽는다 */}
      {basisShown && (
        <p id={basisId} className="sr-only">
          {base === null
            ? choicePriceBasis(partial)
            : materialPriceBasis(partial)}
        </p>
      )}
      <PrecisionField
        materials={materials}
        options={options}
        onChange={onChange}
        badge={precisionBadge}
      />
    </fieldset>
  );
}

/** 다른 재질 금액: 고른 재질 합계와의 차이 */
function priceDiffText(diff: number) {
  if (diff === 0) return '같은 금액';
  return `${diff > 0 ? '+' : '−'}${formatMoney(Math.abs(diff))}`;
}

/** 고른 재질은 합계, 다른 재질은 차이일 때 기준 한 줄 */
function materialPriceBasis(partial: boolean) {
  return `고른 재질은 ${partial ? '지금까지 예상 금액' : '예상 금액 합계'}, 다른 재질은 바뀌는 금액 · 부가세 포함`;
}
