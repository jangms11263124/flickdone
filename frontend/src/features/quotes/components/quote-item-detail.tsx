import type { ReactNode, Ref } from 'react';
import { CircleAlert } from 'lucide-react';
import { DfmBadge, DfmCheckBadge } from '@/components/status/status-badge';
import { Money, Quantity } from '@/components/ui/amount';
import { Sentences } from '@/components/ui/sentences';
import { cn } from '@/lib/utils';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import {
  dfmMeasureText,
  dfmRuleName,
  itemConditions,
  itemTitle,
  lineBreakdown,
  warnCount,
} from '../utils/quote-sheet';

type QuoteItemDetailProps = {
  item: QuoteSheetItem;
  names: CatalogNames | null;
  /** 좁은 화면에서 품목을 고르면 이 제목으로 포커스를 옮긴다 */
  headingRef?: Ref<HTMLHeadingElement>;
};

/** 가운데: 고른 품목의 조건 · 단가 내역 · 제작 가능 여부 검사 */
export function QuoteItemDetail({
  item,
  names,
  headingRef,
}: QuoteItemDetailProps) {
  const conditions = itemConditions(item.options, names);
  const { quantity } = item.options;

  return (
    <section
      aria-labelledby="quote-item-title"
      className="grid min-w-0 content-start gap-6"
    >
      <div className="grid gap-1">
        <h2
          id="quote-item-title"
          ref={headingRef}
          tabIndex={-1}
          className="scroll-mt-4 text-section [overflow-wrap:anywhere]"
        >
          {itemTitle(item)}
        </h2>
        <p className="text-body text-muted-foreground">
          {conditions.join(' · ')}
          {quantity !== null && (
            <>
              {conditions.length > 0 && ' · '}
              <Quantity value={quantity} />
            </>
          )}
        </p>
      </div>
      <PriceBreakdown item={item} />
      <DfmChecks item={item} />
    </section>
  );
}

type PriceCardProps = {
  label: string;
  /** 식의 기호 (×, −, +, =). 화면 읽기 프로그램은 label로 읽는다 */
  sign?: string;
  caption?: string;
  highlight?: boolean;
  children: ReactNode;
};

function PriceCard({
  label,
  sign,
  caption,
  highlight,
  children,
}: PriceCardProps) {
  return (
    <div
      className={cn(
        'grid content-start gap-0.5 rounded-card border p-3',
        highlight ? 'border-primary bg-accent' : 'border-border',
      )}
    >
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="text-body font-semibold">
        {sign && (
          <span aria-hidden="true" className="mr-1 text-muted-foreground">
            {sign}
          </span>
        )}
        {children}
      </dd>
      {caption && (
        <dd className="text-caption text-muted-foreground">{caption}</dd>
      )}
    </div>
  );
}

/** 단가 × 수량 − 수량 할인 + 후처리 = 품목 금액. 원가 · 마진 · 보정 계수는 보이지 않는다 (docs/screens.md 5장 2번) */
function PriceBreakdown({ item }: { item: QuoteSheetItem }) {
  return (
    <section aria-labelledby="price-breakdown-title" className="grid gap-3">
      <h3 id="price-breakdown-title" className="text-title">
        단가 내역
      </h3>
      {item.price ? (
        <PriceCards item={item} price={item.price} />
      ) : (
        <p className="flex gap-2 rounded-card border border-border p-4 text-body text-muted-foreground">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <Sentences text="이 품목은 자동으로 금액을 내지 못했어요. 운영자가 확인한 뒤 금액을 알려드려요." />
        </p>
      )}
    </section>
  );
}

function PriceCards({
  item,
  price,
}: {
  item: QuoteSheetItem;
  price: NonNullable<QuoteSheetItem['price']>;
}) {
  const line = lineBreakdown(price, item.options.quantity);
  return (
    <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <PriceCard label="단가">
          <Money amount={line.unitPrice} />
        </PriceCard>
        {line.quantity !== null && (
          <PriceCard label="수량" sign="×">
            <Quantity value={line.quantity} />
          </PriceCard>
        )}
        {line.discount !== null && (
          <PriceCard
            label="수량 할인"
            sign="−"
            caption={
              line.discountPercent > 0
                ? `${line.discountPercent}% 할인`
                : '할인 없음'
            }
          >
            <Money amount={line.discount} />
          </PriceCard>
        )}
        <PriceCard label="후처리" sign="+" caption="품목마다 한 번">
          <Money amount={line.finishing} />
        </PriceCard>
        <PriceCard label="품목 금액" sign="=" highlight>
          <Money amount={line.total} />
        </PriceCard>
      </dl>
      {item.pricingSource === 'MANUAL' && (
        <p className="text-caption text-muted-foreground">
          운영자가 확인해 정한 금액이에요.
        </p>
      )}
    </>
  );
}

/** 규칙별 판정 · 측정값 · 기준값 · 설명 (docs/screens.md 5장 4번 · 9번) */
function DfmChecks({ item }: { item: QuoteSheetItem }) {
  const { verdict, checks } = item.dfm;
  return (
    <section
      aria-labelledby="dfm-title"
      className="grid gap-3 rounded-card border border-border p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="dfm-title" className="text-title">
          제작 가능 여부 검사
        </h3>
        <DfmBadge verdict={verdict} warnCount={warnCount(item.dfm)} />
      </div>
      {checks.length === 0 ? (
        <p className="text-body text-muted-foreground">
          <Sentences
            text={
              verdict === null
                ? '자동으로 검사하지 못했어요. 운영자가 확인해요.'
                : '확인할 문제가 없어요.'
            }
          />
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {checks.map((check, index) => {
            const measure = dfmMeasureText(check);
            return (
              <li
                key={`${check.ruleCode}-${index}`}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 py-3 first:pt-0 last:pb-0"
              >
                <DfmCheckBadge verdict={check.verdict} />
                <div className="grid gap-1">
                  <p className="text-label font-semibold">
                    {dfmRuleName(check.ruleCode)}
                  </p>
                  {measure && (
                    <p className="text-caption text-muted-foreground tabular-nums">
                      {measure}
                    </p>
                  )}
                  <p className="text-caption text-muted-foreground">
                    <Sentences text={check.explanation} />
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
