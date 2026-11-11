import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { Money } from '@/components/ui/amount';
import { buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { formatMoney } from '@/lib/format';
import { formatBusinessDays, formatDate } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  itemNoLabel,
  minimumOrderAmount,
  warnCount,
} from '../utils/quote-sheet';

/**
 * 금액 한 줄 (왼쪽 이름 · 오른쪽 금액). 05-3 주문 요약도 쓴다.
 * min-w-0: 그리드 안에서도 긴 이름이 줄어들어 금액이 칸 밖으로 밀리지 않게
 */
export const AMOUNT_ROW =
  'flex min-w-0 items-baseline justify-between gap-3 text-right [&>dt]:text-left';

/**
 * 부가세를 더하기 전 금액(공급가) 한 줄. 02 금액 자세히 · 05-3 주문 요약도 같은 줄을 쓴다.
 * '공급가'는 고객이 잘 모르는 말이라 화면에는 '부가세 전 금액'으로 쓴다 (S15P31D110-326)
 */
export function SupplyRow({
  total,
  className,
}: Readonly<{ total: number; className?: string }>) {
  return (
    <div className={cn(AMOUNT_ROW, className)}>
      <dt>
        부가세 전 금액
        <span className="block text-caption text-muted-foreground">
          100원 단위 반올림
        </span>
      </dt>
      <dd className="font-semibold">
        <Money amount={total} />
      </dd>
    </div>
  );
}

/** 부가세 한 줄. 02 금액 자세히도 같은 줄을 쓴다 */
export function VatRow({ vat }: Readonly<{ vat: number }>) {
  return (
    <div className={AMOUNT_ROW}>
      <dt className="text-muted-foreground">부가세 (10%)</dt>
      <dd>
        <Money amount={vat} />
      </dd>
    </div>
  );
}

/**
 * 오른쪽: 품목 금액 합계 · 부가세 전 금액(공급가) · 부가세 · 합계, 최소 주문 금액 · 예상 납기, 확인할 경고.
 * 금액이 정해지지 않은 품목이 있으면(partial) 납기 · 최소 주문 금액을 확정해 안내하지 않는다 (docs/quote-api-guide.md)
 */
export function QuoteSummary({
  quote,
  showOrderWarnings,
  actions,
  onSelectItem,
}: {
  quote: QuoteSheet;
  /** 주문할 수 있는 견적(QUOTED · 만료 전)에만 '주문할 때 확인할 경고'를 보인다 */
  showOrderWarnings: boolean;
  /** 카드 맨 아래 보조 행동(견적서 PDF 받기, docs/screens.md 5장 78번) */
  actions?: ReactNode;
  /** 경고 요약의 품목 번호를 누르면 그 품목을 고른다 */
  onSelectItem?: (itemNo: number) => void;
}) {
  const { summary, items } = quote;
  const pricedCount = items.filter((item) => item.price !== null).length;
  const warned = items.filter((item) => warnCount(item.dfm) > 0);
  const warnTotal = warned.reduce((sum, item) => sum + warnCount(item.dfm), 0);

  return (
    <aside
      aria-labelledby="quote-summary-title"
      className="grid content-start gap-4 rounded-card border border-border bg-card p-4 lg:col-start-2 xl:col-start-auto"
    >
      <h2 id="quote-summary-title" className="text-title font-semibold">
        견적 금액
      </h2>
      <dl className="grid gap-2 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">
            {summary.partial
              ? `품목 금액 합계 (${items.length}품목 중 ${pricedCount}품목)`
              : `품목 금액 합계 (${items.length}품목)`}
          </dt>
          <dd>
            <Money amount={summary.itemsTotal} />
          </dd>
        </div>
        <SupplyRow total={summary.total} />
        <VatRow vat={summary.vat} />
        <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
          {/* 금액 미정 품목이 빠진 값이라 확정 청구 금액처럼 보이지 않게 한다 (와이어프레임 14 '부분 합계') */}
          <dt className="text-title">
            {summary.partial ? '부분 합계' : '합계'}
          </dt>
          <dd>
            <Money amount={summary.totalWithVat} className="text-price" />
          </dd>
        </div>
      </dl>

      {summary.partial ? (
        <p className="text-caption text-muted-foreground">
          <Sentences text="금액이 정해지지 않은 품목은 합계에 넣지 않았어요. 운영자가 확인하면 합계와 예상 납기를 다시 알려드려요." />
        </p>
      ) : (
        <DeliveryNote quote={quote} />
      )}

      {showOrderWarnings && warnTotal > 0 && (
        // 카드 안 상태 안내는 테두리 없이 상태 색 바탕으로 (docs/ui-rules.md 3.2)
        <div className="grid gap-1 rounded-card bg-warning-bg px-3 py-2.5">
          {/* 경고가 주문을 막는지부터 말한다. 막지 않고 05-3에서 하나씩 확인한다 */}
          <p className="text-label font-semibold text-warning">
            경고 {warnTotal}개, 주문은 할 수 있어요
          </p>
          {/* 파일 이름은 왼쪽 품목 목록에 있어 번호로 가리키고, 누르면 그 품목의 검사 결과로 간다(긴 이름이 카드를 늘이지 않게) */}
          <p className="text-caption text-muted-foreground">
            품목{' '}
            {warned.map((item, index) => (
              <Fragment key={item.itemNo}>
                {index > 0 && ' · '}
                {onSelectItem ? (
                  <button
                    type="button"
                    onClick={() => onSelectItem(item.itemNo)}
                    aria-label={`품목 ${itemNoLabel(item.itemNo)} 경고 보기`}
                    // 문장 안 번호라도 누르는 곳은 24px 이상(옆 번호와 붙지 않게). 줄 높이는 위아래 음수 여백으로 그대로 둔다
                    className="-my-1 inline-flex min-h-7 min-w-8 items-center justify-center rounded-button font-mono text-foreground tabular-nums underline underline-offset-2 hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {itemNoLabel(item.itemNo)}
                  </button>
                ) : (
                  <span className="font-mono tabular-nums">
                    {itemNoLabel(item.itemNo)}
                  </span>
                )}
              </Fragment>
            ))}
            에 있어요.
            <br />
            주문할 때 하나씩 확인해요.
          </p>
        </div>
      )}
      {actions}
    </aside>
  );
}

/** 예상 납기 · 희망 납기를 금액 아래 같은 줄 모양으로 두고, 최소 주문 금액 안내를 그 아래에 둔다 */
function DeliveryNote({ quote }: { quote: QuoteSheet }) {
  const { summary } = quote;
  return (
    <div className="grid gap-3">
      <DueDates quote={quote} />
      {summary.minimumOrderMet ? (
        <p className="text-caption text-muted-foreground">
          최소 주문 금액 충족
        </p>
      ) : (
        // 조건 바꾸기(05-2)가 아직 없어 품목 · 수량을 늘려 새로 견적을 받게 한다
        <div className="grid justify-items-start gap-3 rounded-card bg-warning-bg p-3">
          <p className="text-caption text-warning">
            최소 주문 금액 {formatMoney(minimumOrderAmount(summary))}(부가세
            전)까지 <strong>{formatMoney(summary.shortfallKrw)}</strong>이
            모자라요. <br />
            품목이나 수량을 늘려 새 견적을 받으면 주문할 수 있어요.
          </p>
          <Link href="/quote/new" className={buttonVariants()}>
            새 견적 받기
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * 예상 납기 '11월 12일 (목) · 6영업일' · 희망 납기 '11월 20일 (금)'. 금액 다음으로 주문을 정하는 값이라 금액과 같은 줄 모양으로 둔다.
 * 05 · 05-3 요약에서 쓴다 (docs/screens.md 5장 24번). 날짜 꼴은 lib/format-date.ts
 */
export function DueDates({ quote }: { quote: QuoteSheet }) {
  const { summary, requestedDueDate } = quote;
  if (!summary.expectedDueDate && !requestedDueDate) return null;
  return (
    <dl className="grid gap-2 border-t border-border pt-3 text-body">
      {summary.expectedDueDate && (
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">예상 납기</dt>
          <dd className="tabular-nums">
            <span className="font-semibold">
              {formatDate(summary.expectedDueDate)}
            </span>
            {summary.leadTimeBusinessDays !== null && (
              <span className="text-muted-foreground">
                {' · '}
                {formatBusinessDays(summary.leadTimeBusinessDays)}
              </span>
            )}
          </dd>
        </div>
      )}
      {requestedDueDate && (
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">희망 납기</dt>
          <dd className="tabular-nums">{formatDate(requestedDueDate)}</dd>
        </div>
      )}
    </dl>
  );
}
