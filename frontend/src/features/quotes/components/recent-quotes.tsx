'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import { refocusWithin } from '@/lib/focus';
import type { RecentQuotes as RecentQuotesData } from '../hooks/use-recent-quotes';
import {
  quoteListAction,
  quoteListPath,
  quoteValidity,
  recentExpiryText,
  recentQuoteNote,
  shownQuoteStatus,
  type QuoteListItem,
} from '../utils/quote-list';
import {
  DiscardQuoteButton,
  DiscardQuoteDialog,
  focusAfterDiscard,
  type DiscardTarget,
} from './discard-quote-dialog';
import { QuoteValidity } from './quote-validity';

/**
 * 02 다시 온 고객의 최근 견적 이어 하기 (와이어프레임 v1.1 QuoteNewEmptyBack).
 * AI 대화 탭 맨 위에 카드로 둔다. 이어 할 견적만 오고(useRecentQuotes), 전체 보기는 08 견적 탭으로.
 * 상태는 글자만(할 일 · 문제만 색, docs/screens.md 5장 27번), 버튼은 할 일이 있는 견적에만(5장 26번).
 * 견적 줄마다 상자를 두지 않고 카드 하나 안에서 구분선으로 나눈다(06 견적 품목과 같음, docs/ui-rules.md 4.4).
 * 작성 중 견적은 '이어 하기' 옆 휴지통으로 버린다(08 견적 탭과 같은 확인 창, 5장 108번). 버리면 목록을 다시 불러온다
 */
export function RecentQuotes({ quotes, loadedAt, refresh }: RecentQuotesData) {
  const [target, setTarget] = useState<DiscardTarget | null>(null);
  const opened = useRef<DiscardTarget | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // 마지막 견적을 버리면 이 카드가 사라진다. 그때 포커스를 옮길 곳(AI 대화 탭 안)을 열 때 잡아 둔다
  const fallbackRef = useRef<Element | null>(null);

  const openDiscard = (quote: QuoteListItem, opener: HTMLElement) => {
    const next = {
      quote,
      index: quotes.findIndex((item) => item.quoteNo === quote.quoteNo),
      opener,
    };
    opened.current = next;
    fallbackRef.current =
      listRef.current?.closest('[role="tabpanel"]') ??
      listRef.current?.parentElement?.parentElement ??
      null;
    setTarget(next);
  };

  const focusAfterClose = (event: Event) => {
    const closed = opened.current;
    opened.current = null;
    if (!closed) return;
    event.preventDefault();
    if (focusAfterDiscard(closed, listRef.current, quotes)) return;
    const fallback = fallbackRef.current;
    if (fallback?.isConnected) refocusWithin(fallback);
  };

  return (
    // AI 대화 칸 안에 놓이므로 옆 대화 카드처럼 테두리 없이 옅은 바탕만 둔다(카드 안 카드를 만들지 않는다, docs/ui-rules.md 3.11)
    <section
      aria-labelledby="recent-quotes-title"
      className="grid content-start gap-3 rounded-card bg-secondary p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="recent-quotes-title" className="text-label font-semibold">
          최근 견적 이어 하기
        </h2>
        {/* 카드 안 할 일 링크(이어 하기 · 주문하기)와 같은 모양 */}
        <Link
          href="/quotes"
          className="inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
        >
          전체 보기
        </Link>
      </div>
      <ul ref={listRef} className="divide-y divide-border">
        {quotes.map((quote) => (
          <RecentQuoteCard
            key={quote.quoteNo}
            quote={quote}
            now={loadedAt}
            onDiscard={refresh ? openDiscard : undefined}
          />
        ))}
      </ul>
      {refresh && (
        <DiscardQuoteDialog
          quote={target?.quote ?? null}
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
          onDiscarded={async (quoteNo) => {
            await refresh(quoteNo);
            setTarget(null);
          }}
          onStale={() => refresh()}
          onCloseAutoFocus={focusAfterClose}
        />
      )}
    </section>
  );
}

/**
 * 최근 견적 한 줄. 줄 어디를 눌러도 견적으로 가고, 할 일이 있으면(주문하기 · 이어 하기) 오른쪽 아래에 둔다.
 * 오른쪽 위는 금액이 있을 때만 쓰고, 오른쪽 아래 칸은 버튼이 없어도 유효기간 배지 높이를 지켜 줄 높이를 맞춘다.
 * 버튼의 누르는 영역(44px)은 위아래로 넘치게 두어 줄이 그만큼 높아지지 않게 한다 (AI 대화 칸에서 아래 인사가 밀리지 않게)
 */
function RecentQuoteCard({
  quote,
  now,
  onDiscard,
}: {
  quote: QuoteListItem;
  now: number;
  /** 작성 중 견적의 휴지통을 누름. 없으면 휴지통을 두지 않는다 */
  onDiscard?: (quote: QuoteListItem, opener: HTMLElement) => void;
}) {
  const status = shownQuoteStatus(quote, now);
  const action = quoteListAction(quote.quoteNo, status);
  const note = recentQuoteNote(status, quote);
  const validity = quoteValidity(status, quote.expiresAt, now);
  const expiry = validity && recentExpiryText(validity);

  return (
    <li className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3">
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={quoteListPath(quote.quoteNo, status)}
          data-quote-link={quote.quoteNo}
          className="font-mono font-bold tabular-nums after:absolute after:inset-0 hover:text-primary"
        >
          {quote.quoteNo}
        </Link>
        <QuoteStatusBadge status={status} className="text-label" />
      </p>
      <p className="text-right font-bold whitespace-nowrap">
        {quote.totalWithVat !== null && (
          <Money amount={quote.totalWithVat} currency={quote.currency} />
        )}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 text-label text-muted-foreground">
        {note}
        {validity && expiry && (
          <>
            {note && <span aria-hidden="true">·</span>}
            <QuoteValidity
              validity={validity}
              label={expiry}
              className="text-label"
            />
          </>
        )}
      </p>
      <p className="flex min-h-7.5 items-center justify-end gap-3">
        {status === 'DRAFT' && onDiscard && (
          // 글자 링크 옆이라 작게(32px) 두고, 누르는 영역(44px)과 함께 줄 높이를 넘치게 둔다
          <span className="-my-1 inline-flex">
            <DiscardQuoteButton
              quoteNo={quote.quoteNo}
              size="icon-sm"
              onClick={(opener) => onDiscard(quote, opener)}
            />
          </span>
        )}
        {action && (
          <Link
            href={action.href}
            aria-label={`${quote.quoteNo} ${action.label}`}
            className="relative -my-2.5 inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
          >
            {action.label}
          </Link>
        )}
      </p>
    </li>
  );
}
