'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { TriangleAlert } from 'lucide-react';
import { Money } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { formatKstDateTime, formatQuantity } from '@/lib/format';
import type { CatalogNames, QuoteSheet } from '../api/quote-sheet-api';
import { usePlaceOrder } from '../hooks/use-place-order';
import { useQuoteSheet, useTimePassed } from '../hooks/use-quote-sheet';
import {
  confirmBlockedNote,
  orderWarnings,
  type WarnedItem,
} from '../utils/order-confirm';
import { decodeQuoteNo, quoteSheetPath } from '../utils/quote-route';
import {
  EXPIRED_NOTICE,
  isExpired,
  itemConditions,
  itemTitle,
  lineBreakdown,
  orderBlockedReason,
  revisionLabel,
} from '../utils/quote-sheet';
import { QuoteLoadError } from './quote-load-error';
import { QuoteSteps } from './quote-steps';
import { AMOUNT_ROW, DueDates } from './quote-summary';

// 제목을 테두리 위가 아니라 카드 안에 둔다 (띄운 legend는 일반 칸처럼 놓인다)
const LEGEND = 'float-left text-title';

/**
 * 05-3 주문 정보 · 확정 (F3-02). 주문할 수 있는 견적(QUOTED · 만료 전 · 금액 확정 · 최소 금액 충족)만 들어오고,
 * 아니면 견적서(05 · 06)로 보낸다. 견적서가 주문할 수 없는 이유를 보여 준다.
 * 받는 분 · 연락처 · 배송지 · 상태 알림 동의는 POST /orders에 칸이 없어 P1 (docs/screens.md 4장)
 */
export function QuoteOrder() {
  const { quoteNo } = useParams<{ quoteNo: string }>();
  const decoded = decodeQuoteNo(quoteNo);
  // 다른 견적으로 옮기면 체크와 멱등성 키를 처음부터
  return <QuoteOrderLoader key={decoded} quoteNo={decoded} />;
}

function QuoteOrderLoader({ quoteNo }: { quoteNo: string }) {
  const router = useRouter();
  const { state, reload } = useQuoteSheet(quoteNo);
  const sheetPath = quoteSheetPath(quoteNo);
  const leaving =
    state.status === 'draft' ||
    (state.status === 'ready' && orderBlockedReason(state.quote) !== null);

  useEffect(() => {
    if (leaving) router.replace(sheetPath);
  }, [leaving, router, sheetPath]);

  // 견적서로 옮기는 중에는 04 단계를 켜지 않는다 (05 견적서도 이미 주문한 견적 · DRAFT는 단계 표시를 뺀다)
  return (
    <>
      {!leaving && <QuoteSteps current="order" />}
      {state.status === 'error' ? (
        <QuoteLoadError {...state} onRetry={reload} />
      ) : state.status === 'ready' && !leaving ? (
        <OrderForm quote={state.quote} names={state.names} />
      ) : (
        <p role="status" className="py-12 text-body text-muted-foreground">
          {leaving ? '견적서로 옮기는 중이에요' : '견적을 불러오는 중이에요'}
        </p>
      )}
    </>
  );
}

function OrderForm({
  quote,
  names,
}: {
  quote: QuoteSheet;
  names: CatalogNames | null;
}) {
  const noteId = useId();
  // 화면을 연 채 유효기간이 지나면 주문 확정 대신 새 견적을 안내한다
  const expired = isExpired(quote, useTimePassed(quote.expiresAt));
  const { warned, clean } = orderWarnings(quote.items);
  const warningCount = warned.reduce(
    (sum, item) => sum + item.warnings.length,
    0,
  );
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [agreed, setAgreed] = useState(false);
  const { place, placing, failure } = usePlaceOrder(quote);

  const note = confirmBlockedNote({
    remaining: warningCount - checked.size,
    agreed,
  });
  // 다시 눌러도 같은 결과인 실패(만료 · 이미 주문 · 리비전 바뀜 등) 뒤에는 잠근다
  const canConfirm = !expired && note === null && failure?.canRetry !== false;

  const toggle = (key: string, on: boolean) =>
    setChecked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canConfirm && !placing) place(warningCount > 0);
  };

  return (
    <form noValidate onSubmit={submit} className="grid gap-6 pt-6 md:pt-8">
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-6">
          <header className="grid gap-1">
            <h1 className="text-page">주문 정보 확인</h1>
            <p className="text-body text-muted-foreground">
              견적서{' '}
              <span className="whitespace-nowrap tabular-nums">
                {quote.quoteNo}
              </span>{' '}
              · {revisionLabel(quote.revisionNo)}
              {quote.expiresAt && (
                <>
                  {' · '}
                  <span className="tabular-nums">
                    {formatKstDateTime(quote.expiresAt)}
                  </span>
                  까지 유효
                </>
              )}
              {' · '}주문하면 지금 조건과 금액 그대로 제작해요.
            </p>
          </header>
          {expired && (
            <p className="rounded-card bg-warning-bg p-4 text-body text-warning">
              <Sentences text={EXPIRED_NOTICE} />
            </p>
          )}
          <OrderItems quote={quote} names={names} />
          {warned.length > 0 && (
            <WarningChecks
              warned={warned}
              clean={clean}
              total={warningCount}
              checked={checked}
              onToggle={toggle}
              disabled={placing || expired}
            />
          )}
        </div>

        <div className="grid content-start gap-4">
          <OrderSummary quote={quote} />
          <PaymentSteps />
          <fieldset
            disabled={placing || expired}
            className="grid gap-2 rounded-card border border-border p-4"
          >
            <legend className={LEGEND}>동의</legend>
            <label className="flex items-start gap-2 text-label">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              {warningCount > 0
                ? '[필수] 품목 · 수량 · 금액과 제작 경고를 확인했어요'
                : '[필수] 품목 · 수량 · 금액을 확인했어요'}
            </label>
          </fieldset>
        </div>
      </div>

      <footer className="sticky bottom-0 z-10 -mx-4 grid gap-3 border-t border-border bg-background px-4 py-3 md:-mx-8 md:px-8 lg:flex lg:flex-wrap lg:items-center lg:gap-4">
        {failure && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-danger lg:basis-full"
          >
            <p className="min-w-0">
              <Sentences text={failure.message} />
            </p>
            {failure.link && (
              <Link
                href={failure.link.href}
                className="font-semibold underline underline-offset-4"
              >
                {failure.link.label}
              </Link>
            )}
          </div>
        )}
        {/* 실패 안내가 떠 있어도 아직 막힌 이유는 따로 보인다 */}
        <p
          id={noteId}
          role="status"
          className="flex items-start gap-1.5 text-label text-warning lg:flex-1"
        >
          {!expired && note && (
            <>
              <TriangleAlert
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              {note}
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1 lg:ml-auto">
          <Link
            href={quoteSheetPath(quote.quoteNo)}
            className={buttonVariants()}
          >
            견적서로 돌아가기
          </Link>
          {expired ? (
            <Link
              href="/quote/new"
              className={buttonVariants({ variant: 'primary' })}
            >
              새 견적 받기
            </Link>
          ) : (
            <Button
              type="submit"
              variant="primary"
              disabled={!canConfirm}
              loading={placing}
              loadingText="주문하는 중"
              aria-describedby={note ? noteId : undefined}
            >
              주문 확정
            </Button>
          )}
        </div>
      </footer>
    </form>
  );
}

/** 제작 조건 · 품목 금액 요약. 조건 바꾸기(05-2)가 생기면 '견적서에서 바꾸기'를 붙인다 */
function OrderItems({
  quote,
  names,
}: {
  quote: QuoteSheet;
  names: CatalogNames | null;
}) {
  return (
    <section
      aria-labelledby="order-items-title"
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <h2 id="order-items-title" className="text-title">
        제작 조건 · 품목 {quote.items.length}개
      </h2>
      <ul className="grid gap-2">
        {quote.items.map((item) => {
          const { quantity } = item.options;
          const line = item.price && lineBreakdown(item.price, quantity);
          // 05 단가 내역처럼 할인율로 금액이 맞을 때만 할인을 적는다 (운영자가 정한 금액이면 빼기)
          const discounted =
            line && line.discount !== null && line.discountPercent > 0;
          const parts = [
            ...itemConditions(item.options, names),
            ...(quantity === null ? [] : [formatQuantity(quantity)]),
            ...(discounted ? [`${line.discountPercent}% 할인`] : []),
          ];
          return (
            <li
              key={item.itemNo}
              className="flex items-baseline justify-between gap-3"
            >
              <p className="min-w-0 text-body [overflow-wrap:anywhere]">
                <span className="font-semibold">{itemTitle(item)}</span>{' '}
                <span className="text-muted-foreground">
                  {parts.join(' · ')}
                </span>
              </p>
              {item.price && (
                <Money amount={item.price.lineTotal} className="text-body" />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 경고(WARN) 항목별 체크. 모두 체크해야 주문을 확정할 수 있다 (docs/screens.md 1장 05-3) */
function WarningChecks({
  warned,
  clean,
  total,
  checked,
  onToggle,
  disabled,
}: {
  warned: WarnedItem[];
  clean: string[];
  total: number;
  checked: ReadonlySet<string>;
  onToggle: (key: string, on: boolean) => void;
  disabled: boolean;
}) {
  return (
    <fieldset
      disabled={disabled}
      className="grid gap-3 rounded-card border border-warning bg-card p-4"
    >
      <legend className={`${LEGEND} flex items-center gap-2`}>
        제작 경고 확인{' '}
        <span className="text-warning tabular-nums">
          {checked.size} / {total}
        </span>
      </legend>
      <p className="text-caption text-muted-foreground">
        <Sentences text="확인한 경고 때문에 출력이 실패하면 다시 만드는 비용을 추가로 청구하고 납기도 늦어져요. 그 밖의 이유로 실패하면 추가 비용 없이 다시 만들어요." />
      </p>
      {warned.map((item) => (
        <div key={item.itemNo} className="grid gap-2">
          <p className="text-label font-semibold [overflow-wrap:anywhere]">
            {item.title}
          </p>
          <ul className="grid gap-2">
            {item.warnings.map((warning) => (
              <li key={warning.key}>
                <label className="flex items-start gap-2 text-label">
                  <input
                    type="checkbox"
                    checked={checked.has(warning.key)}
                    onChange={(event) =>
                      onToggle(warning.key, event.target.checked)
                    }
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="grid gap-0.5">
                    <span>
                      {warning.rule}
                      {warning.measure && (
                        <span className="text-muted-foreground tabular-nums">
                          {' '}
                          ({warning.measure})
                        </span>
                      )}
                    </span>
                    {warning.explanation && (
                      <span className="text-caption text-muted-foreground">
                        <Sentences text={warning.explanation} />
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {clean.length > 0 && (
        <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {clean.join(' · ')}은 경고가 없어요.
        </p>
      )}
    </fieldset>
  );
}

/** 공급가(부가세 별도) · 부가세 · 합계와 납기. 주문하면 이 금액이 청구 금액이 된다 */
function OrderSummary({ quote }: { quote: QuoteSheet }) {
  const { summary } = quote;
  return (
    <section
      aria-labelledby="order-summary-title"
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id="order-summary-title" className="text-title">
        주문 요약
      </h2>
      <dl className="grid gap-2 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">공급가 (부가세 별도)</dt>
          <dd>
            <Money amount={summary.total} />
          </dd>
        </div>
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">부가세 (10%)</dt>
          <dd>
            <Money amount={summary.vat} />
          </dd>
        </div>
        <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
          <dt className="text-title">합계</dt>
          <dd>
            <Money amount={summary.totalWithVat} className="text-price" />
          </dd>
        </div>
      </dl>
      <div className="grid gap-1">
        <DueDates quote={quote} />
      </div>
    </section>
  );
}

const ORDER_FLOW = ['접수', '결제 · 파일 확인', '제작 대기', '제작 중'];

/** 결제 · 진행 순서. 결제 방법(입금 계좌 등)은 기업 확인 뒤 붙인다 (docs/screens.md 4장 · 5장 11번) */
function PaymentSteps() {
  return (
    <section
      aria-labelledby="payment-steps-title"
      className="grid gap-2 rounded-card bg-secondary p-4"
    >
      <h2 id="payment-steps-title" className="text-label font-semibold">
        결제 · 진행 순서
      </h2>
      <p className="text-caption text-muted-foreground">
        <Sentences text="주문을 확정하면 청구 금액을 메일로 보내드려요. 결제가 확인되면 파일을 마지막으로 점검하고 제작을 시작해요." />
      </p>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-muted-foreground">
        {ORDER_FLOW.map((step, index) => (
          <li key={step} className="flex items-center gap-1.5">
            {index > 0 && <span aria-hidden="true">→</span>}
            {step}
          </li>
        ))}
      </ol>
    </section>
  );
}
