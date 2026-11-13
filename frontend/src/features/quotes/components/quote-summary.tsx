import { Fragment, type ReactNode, type Ref } from 'react';
import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { formatMoney } from '@/lib/format';
import { formatBusinessDays, formatDate } from '@/lib/format-date';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  itemNoLabel,
  minimumOrderAmount,
  warnCount,
} from '../utils/quote-sheet';
import { AMOUNT_ROW, AmountBreakdown, TotalAmountRow } from './amount-rows';

/**
 * 오른쪽: 합계(낼 돈, 맨 위에 크게) · 금액 구성 접기 · 예상 납기 · 최소 주문 금액, 주문할 때 동의할 경고(없고 안내만 있으면 흐린 한 줄).
 * 금액이 정해지지 않은 품목이 있으면(partial) 납기 · 최소 주문 금액을 확정해 안내하지 않는다 (docs/quote-api-guide.md)
 */
export function QuoteSummary({
  quote,
  showOrderWarnings,
  actions,
  onSelectItem,
  totalRef,
}: {
  quote: QuoteSheet;
  /** 주문할 수 있는 견적(QUOTED · 만료 전)에만 '주문할 때 확인할 경고'를 보인다 */
  showOrderWarnings: boolean;
  /** 카드 맨 아래 보조 행동(견적서 PDF 받기, docs/screens.md 5장 78번) */
  actions?: ReactNode;
  /** 경고 요약의 품목 번호를 누르면 그 품목을 고른다 */
  onSelectItem?: (itemNo: number) => void;
  /** 넓은 화면 아래 바가 이 합계가 보이는 동안 같은 금액을 숨긴다 */
  totalRef?: Ref<HTMLDivElement>;
}) {
  const { summary, items } = quote;
  const pricedCount = items.filter((item) => item.price !== null).length;
  // 경고 수는 주문할 때 동의가 필요한 것(ackRequired)만 센다. 품목 배지 · 주문 동의 체크와 같은 기준 (S15P31D110-368)
  const ackCount = (item: (typeof items)[number]) =>
    item.dfm.checks.filter((check) => check.ackRequired).length;
  const warned = items.filter((item) => ackCount(item) > 0);
  const ackTotal = warned.reduce((sum, item) => sum + ackCount(item), 0);
  // 동의가 필요 없는 WARN(핀 없는 모델의 미세 피처 등)만 있으면 노란 상자 대신 흐린 한 줄
  const noticeOnly =
    ackTotal === 0 && items.some((item) => warnCount(item.dfm) > 0);

  return (
    <aside
      aria-labelledby="quote-summary-title"
      // 같은 줄의 품목 상세가 길어도 카드는 내용 높이만큼만 (늘이면 맨 아래 PDF 받기 밑이 비어 보였다)
      className="grid content-start gap-4 self-start rounded-card border border-border bg-card p-4 lg:col-start-2 xl:col-start-auto"
    >
      <h2 id="quote-summary-title" className="text-title font-semibold">
        견적 금액
      </h2>
      {/* 금액 미정 품목이 빠진 값이라 확정 청구 금액처럼 보이지 않게 한다 (와이어프레임 14 '부분 합계') */}
      <TotalAmountRow
        ref={totalRef}
        label={summary.partial ? '부분 합계' : '합계'}
        amount={summary.totalWithVat}
      />
      <AmountBreakdown
        itemsLabel={
          summary.partial
            ? `품목 금액 합계 (${items.length}품목 중 ${pricedCount}품목)`
            : `품목 금액 합계 (${items.length}품목)`
        }
        itemsTotal={summary.itemsTotal}
        total={summary.total}
        vat={summary.vat}
      />

      {summary.partial ? (
        <p className="text-caption text-muted-foreground">
          <Sentences text="금액이 정해지지 않은 품목은 합계에 넣지 않았어요. 운영자가 확인하면 합계와 예상 납기를 다시 알려드려요." />
        </p>
      ) : (
        <DeliveryNote quote={quote} />
      )}

      {showOrderWarnings && noticeOnly && (
        <p className="text-caption text-muted-foreground">
          검사 안내가 있어요. 주문할 때 따로 동의하지 않아도 돼요.
        </p>
      )}
      {showOrderWarnings && ackTotal > 0 && (
        // 카드 안 상태 안내는 테두리 없이 상태 색 바탕으로 (docs/ui-rules.md 3.2)
        <div className="grid gap-1 rounded-card bg-warning-bg px-3 py-2.5">
          <p className="text-label font-semibold text-warning">
            경고 {ackTotal}개, 주문은 할 수 있어요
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
                    // 문장 안 번호라 보이는 크기는 32×28로 두고 누르는 곳만 ::after로 44×44까지 넓힌다.
                    // 옆 번호의 누르는 곳과 겹치지 않게 좌우 2px을 띄우고, 줄 높이는 위아래 음수 여백으로 그대로 둔다
                    className="relative mx-0.5 -my-1 inline-flex min-h-7 min-w-8 items-center justify-center rounded-button font-mono text-foreground tabular-nums underline underline-offset-2 after:absolute after:-inset-x-1.5 after:-inset-y-2 hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-ring"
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
            주문할 때 하나씩 확인하고 동의해요.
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
