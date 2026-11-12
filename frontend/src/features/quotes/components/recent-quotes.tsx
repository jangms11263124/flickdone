'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { quoteStatusDisplay } from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { refocusWithin } from '@/lib/focus';
import { cn } from '@/lib/utils';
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
 * 02 다시 온 고객의 이어 할 견적 (와이어프레임 v1.1 QuoteNewEmptyBack).
 * 제목 아래 접은 한 줄('이어 할 견적 3개' · 곧 끝나는 견적 도착의 유효기간)로 두고, 누르면 목록을 펼친다.
 * AI 대화 탭은 새로 만들기 한 가지에 집중하게 이 목록을 두지 않는다 (S15P31D110-344, docs/ui-rules.md 3.19).
 * 이어 할 견적만 오고(useRecentQuotes), 전체 보기는 08 견적 탭으로.
 * 상태는 글자만(할 일 · 문제만 색, docs/screens.md 5장 27번), 버튼은 할 일이 있는 견적에만(5장 26번).
 * 견적 줄마다 상자를 두지 않고 칸 하나 안에서 구분선으로 나눈다(06 견적 품목과 같음, docs/ui-rules.md 4.4). 넓은 화면은 옆으로 세 칸.
 * 작성 중 견적은 '이어 하기' 옆 휴지통으로 버린다(08 견적 탭과 같은 확인 창, 5장 108번). 버리면 목록을 다시 불러온다
 */
export function RecentQuotes({
  quotes,
  loadedAt,
  refresh,
  open: openProp,
  onOpenChange,
  className,
}: RecentQuotesData & {
  /** 펼침 여부를 밖에서 쥘 때(넓은 화면 두 칸 높이를 펼친 만큼 풀려고). 없으면 안에서 쥔다 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean) => {
    setInnerOpen(next);
    onOpenChange?.(next);
  };
  const listId = useId();
  const [target, setTarget] = useState<DiscardTarget | null>(null);
  const opened = useRef<DiscardTarget | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // 마지막 견적을 버리면 이 줄이 사라진다. 그때 포커스를 옮길 곳(바로 아래 파일 · 대화 칸)을 열 때 잡아 둔다
  const fallbackRef = useRef<Element | null>(null);

  const openDiscard = (quote: QuoteListItem, opener: HTMLElement) => {
    const next = {
      quote,
      index: quotes.findIndex((item) => item.quoteNo === quote.quoteNo),
      opener,
    };
    opened.current = next;
    fallbackRef.current =
      listRef.current?.closest('section')?.nextElementSibling ?? null;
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
    <section
      aria-labelledby="recent-quotes-title"
      className={cn(
        'grid content-start rounded-card bg-secondary px-4 py-1',
        open && 'pb-3',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3">
        <h2 id="recent-quotes-title" className="text-label font-semibold">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className="-mx-2 inline-flex min-h-11 items-center gap-2 rounded-button px-2 whitespace-nowrap hover:bg-accent"
          >
            이어 할 견적 {quotes.length}개
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'size-4 text-muted-foreground transition-transform motion-reduce:transition-none',
                open && 'rotate-180',
              )}
            />
          </button>
        </h2>
        {/* 접힌 동안만 가장 급한 할 일을 알린다. 펼치면 줄마다 보인다 */}
        {!open && <UrgentNote quotes={quotes} now={loadedAt} />}
        {/* 펼친 목록의 할 일 링크(이어 하기 · 주문하기)와 같은 모양. 접힌 줄은 한 줄로 두려고 펼칠 때만 둔다 */}
        {open && (
          <Link
            href="/quotes"
            className="ml-auto inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
          >
            전체 보기
          </Link>
        )}
      </div>
      <ul
        ref={listRef}
        id={listId}
        hidden={!open}
        // 넓은 화면은 가로 세 칸으로 두어 펼쳐도 아래 '파일 선택' · 입력창이 첫 화면에 남게 한다 (S15P31D110-344)
        className="grid divide-y divide-border lg:grid-cols-3 lg:gap-2 lg:divide-y-0"
      >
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
 * 접은 줄 제목 옆: 곧 끝나는(3일 이하) 주문 가능 견적이 있으면 가장 급한 것 하나('주문 가능 · 2일 후 만료'), 없으면 그리지 않는다.
 * 펼치지 않고 바로 할 일(주문하기)로 가게 링크로 둔다. 이름은 보이는 글자로 시작하고 어느 견적의 무엇인지 덧붙인다 (S15P31D110-344)
 */
function UrgentNote({ quotes, now }: { quotes: QuoteListItem[]; now: number }) {
  const urgent = quotes
    .map((quote) => {
      const status = shownQuoteStatus(quote, now);
      return {
        quote,
        validity: quoteValidity(status, quote.expiresAt, now),
        action: quoteListAction(quote.quoteNo, status),
      };
    })
    .filter(
      ({ validity, action }) =>
        validity?.soon && validity.daysLeft !== null && action,
    )
    .sort(
      (a, b) => (a.validity?.daysLeft ?? 0) - (b.validity?.daysLeft ?? 0),
    )[0];
  const expiry = urgent?.validity && recentExpiryText(urgent.validity);
  if (!urgent?.validity || !urgent.action || !expiry) return null;
  const label = `${quoteStatusDisplay('QUOTED').label} · ${expiry}`;
  return (
    <Link
      href={urgent.action.href}
      aria-label={`${label}, ${urgent.quote.quoteNo} ${urgent.action.label}`}
      className="relative inline-flex min-h-11 items-center rounded-button hover:underline"
    >
      <QuoteValidity
        validity={urgent.validity}
        label={label}
        className="text-label"
      />
    </Link>
  );
}

/**
 * 최근 견적 한 줄. 줄 어디를 눌러도 견적으로 가고, 할 일이 있으면(주문하기 · 이어 하기) 오른쪽 아래에 둔다.
 * 오른쪽 위는 금액이 있을 때만 쓰고, 오른쪽 아래 칸은 버튼이 없어도 유효기간 배지 높이를 지켜 줄 높이를 맞춘다.
 * 버튼의 누르는 영역(44px)은 위아래로 넘치게 두어 줄이 그만큼 높아지지 않게 한다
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
    // 목록 줄로 읽히게: 줄 전체가 눌리는 자리(마우스를 올리면 바탕) + 오른쪽 끝 › (S15P31D110-344)
    <li className="relative -mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-card px-2 py-3 pr-9 transition-colors hover:bg-accent/60 lg:mx-0 lg:bg-card lg:pl-3">
      <ChevronRight
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={quoteListPath(quote.quoteNo, status)}
          data-quote-link={quote.quoteNo}
          className="font-mono font-bold tabular-nums after:absolute after:inset-0 after:rounded-card hover:text-primary"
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
      <p className="flex flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
        {note}
        {validity && expiry && (
          <>
            {note && <span aria-hidden="true">·</span>}
            <QuoteValidity
              validity={validity}
              label={expiry}
              className="text-caption"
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
        {/* 줄 어디를 눌러도 이어 하므로 '이어 하기'는 두지 않고, 다른 곳으로 가는 '주문하기'만 둔다 (S15P31D110-344) */}
        {action?.primary && (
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
