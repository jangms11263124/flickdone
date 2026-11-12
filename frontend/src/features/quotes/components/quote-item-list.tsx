import { Fragment } from 'react';
import { DfmBadge } from '@/components/status/status-badge';
import { formatQuantity } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import {
  dfmNoticeOnly,
  itemConditions,
  lineBreakdown,
} from '../utils/quote-sheet';
import { ItemTitle } from './item-title';

type QuoteItemListProps = {
  items: QuoteSheetItem[];
  names: CatalogNames | null;
  selectedNo: number | undefined;
  onSelect: (itemNo: number) => void;
};

function quantityText(item: QuoteSheetItem) {
  const { quantity } = item.options;
  if (quantity === null) return null;
  const percent = item.price
    ? lineBreakdown(item.price, quantity).discountPercent
    : 0;
  return percent > 0
    ? `${formatQuantity(quantity)} (${percent}% 할인)`
    : formatQuantity(quantity);
}

/**
 * 견적서 왼쪽 품목 목록. 누르면 가운데에 그 품목의 단가 내역 · 검사 결과를 보인다.
 * 품목 금액(부가세 전)은 두지 않는다. 고객 화면 금액은 부가세 포함으로 맞추고 부가세 전 금액은 단가 내역 · 견적 금액 안에만 둔다 (docs/ui-rules.md 3.15, S15P31D110-330)
 */
export function QuoteItemList({
  items,
  names,
  selectedNo,
  onSelect,
}: QuoteItemListProps) {
  return (
    <section
      aria-labelledby="quote-items-title"
      className="grid min-w-0 content-start gap-3"
    >
      <h2 id="quote-items-title" className="text-title font-semibold">
        품목{' '}
        <span className="font-normal text-muted-foreground">
          {items.length}개
        </span>
      </h2>
      <ul className="grid gap-2">
        {items.map((item) => {
          const selected = item.itemNo === selectedNo;
          const conditions = [
            ...itemConditions(item.options, names),
            quantityText(item),
          ].filter((part) => part !== null);
          return (
            <li key={item.itemNo}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(item.itemNo)}
                className={cn(
                  'grid w-full gap-1 rounded-card border p-3 text-left transition-colors',
                  selected
                    ? 'border-primary bg-accent'
                    : 'border-border bg-card hover:bg-secondary',
                )}
              >
                <ItemTitle item={item} className="text-label font-semibold" />
                {/* 좁은 칸(15rem)에서 '10개 (5% 할인)'이 괄호 안에서 끊기지 않게 조건 하나씩은 한 줄로 둔다 */}
                <span className="text-caption text-muted-foreground">
                  {conditions.map((part, index) => (
                    <Fragment key={`${index}-${part}`}>
                      {index > 0 && ' · '}
                      <span className="whitespace-nowrap">{part}</span>
                    </Fragment>
                  ))}
                </span>
                {(!item.price || item.dfm.verdict !== 'PASS') && (
                  <span className="flex flex-wrap items-center gap-2">
                    {!item.price && (
                      <span className="text-caption text-muted-foreground">
                        금액 확인 중
                      </span>
                    )}
                    {/* 제작 가능(PASS)은 표시하지 않고, 경고 개수는 견적 금액 상자에만 둔다 (docs/screens.md 5장 4번) */}
                    {item.dfm.verdict !== 'PASS' && (
                      <DfmBadge
                        verdict={item.dfm.verdict}
                        noticeOnly={dfmNoticeOnly(item.dfm)}
                        icon={null}
                      />
                    )}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
