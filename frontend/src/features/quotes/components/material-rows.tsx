'use client';

import { useId, useState, type ReactNode } from 'react';
import { choiceClassName } from '@/components/chat/choice-chips';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMoney, formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Material } from '../api/catalog-api';
import type { DraftQuoteItem, ItemOptionsPatch } from '../api/quotes-api';
import {
  useMaterialPrices,
  type MaterialPrice,
  type MaterialPriceCache,
} from '../hooks/use-material-prices';
import { patchForMaterial } from '../utils/item-options';
import { PrecisionField } from './condition-fields';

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
  /** 고른 재질 줄 금액. 합계 미리보기의 이 파일 금액을 쓰고 따로 부르지 않는다 */
  selectedPrice?: MaterialPrice;
  /** 받은 재질 금액 (품목을 바꿔도 남게 화면이 들고 있다) */
  priceCache?: MaterialPriceCache;
  disabled?: boolean;
  /** 제목 옆 표시 ('추천') */
  badge?: ReactNode;
  /** 고정밀 출력 글 옆 표시 */
  precisionBadge?: ReactNode;
};

/**
 * 휴대폰 재질 칸 (와이어프레임 v1.1 QuoteNewMobile, docs/screens.md 5장 58번): 라디오 세 줄과 줄마다 그 재질로 만들 때의 금액,
 * '다른 재질 보기'로 나머지를 펼친다. 금액은 이 파일 공급가(수량 기준 · 부가세 별도)이고, 받기 전에는 "계산 중", 못 받으면 비워 둔다.
 * 데스크톱은 금액 없는 재질 카드(MaterialField) 그대로다
 */
export function MaterialRows({
  quoteNo,
  item,
  materials,
  onChange,
  priceable,
  selectedPrice,
  priceCache,
  disabled = false,
  badge,
  precisionBadge,
}: Readonly<MaterialRowsProps>) {
  const name = useId();
  const listId = useId();
  const titleId = useId();
  const badgesId = useId();
  const [open, setOpen] = useState(false);
  const { options } = item;
  const material = materials.find((m) => m.code === options.materialCode);
  const shown = open
    ? materials
    : foldedMaterials(materials, options.materialCode);
  const fetched = useMaterialPrices({
    quoteNo,
    item,
    materials,
    codes: shown
      .map((m) => m.code)
      .filter((code) => !selectedPrice || code !== options.materialCode),
    enabled: priceable,
    cache: priceCache,
  });
  const priceOf = (code: string) =>
    selectedPrice && code === options.materialCode
      ? selectedPrice
      : fetched.get(code);
  const priced =
    priceable &&
    shown.some((m) => {
      const price = priceOf(m.code);
      return price !== undefined && price.kind !== 'none';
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
      <div id={listId} className="grid gap-2">
        {shown.map((m) => {
          const selected = m.code === options.materialCode;
          const price = priced ? priceOf(m.code) : undefined;
          return (
            <label
              key={m.code}
              className={cn(
                choiceClassName,
                'flex min-h-14 items-center gap-3 rounded-card px-4 text-body',
              )}
            >
              <input
                type="radio"
                name={name}
                value={m.code}
                checked={selected}
                onChange={() => onChange(patchForMaterial(m, options))}
                className="size-4 shrink-0 accent-primary"
              />
              <span className="min-w-0 flex-1 font-semibold">{m.name}</span>
              {price?.kind === 'price' && (
                <span
                  className={cn(
                    'shrink-0 font-semibold tabular-nums',
                    selected ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  {formatMoney(price.amount)}
                </span>
              )}
              {price?.kind === 'loading' && (
                <span className="shrink-0 text-label text-muted-foreground">
                  계산 중
                </span>
              )}
            </label>
          );
        })}
      </div>
      {priced && options.quantity && (
        <p className="text-caption text-muted-foreground">
          {formatQuantity(options.quantity)} 기준 · 부가세 별도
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
