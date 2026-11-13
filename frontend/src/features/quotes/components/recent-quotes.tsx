'use client';

import { useId, useRef, useState, type RefObject } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import { quoteStatusDisplay } from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { refocusWithin } from '@/lib/focus';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { chipStripMask, useStripEdges } from '@/shared/hooks/use-chip-strip';
import type { RecentQuotes as RecentQuotesData } from '../hooks/use-recent-quotes';
import {
  isDiscardableQuote,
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
 * 제목 아래 접은 한 줄('이어 할 견적' · 곧 끝나는 주문 가능 견적의 기한)로 두고, 누르면 목록을 펼친다.
 * AI 대화 탭은 새로 만들기 한 가지에 집중하게 이 목록을 두지 않는다 (S15P31D110-344, docs/ui-rules.md 3.19).
 * 이어 할 견적만 오고(useRecentQuotes), 전체 보기는 08 견적 탭으로.
 * 상태는 글자만(할 일 · 문제만 색, docs/screens.md 5장 27번), 버튼은 할 일이 있는 견적에만(5장 26번).
 * 이어 할 견적은 모두 한 줄 카드로 두고 옆으로 밀어 본다(넓은 화면은 세 장, 휴대폰은 한 장과 다음 장 끝이 보인다).
 * 더 있는 쪽 끝을 흐린다. 휠은 페이지를 내리게 두고(줄 위에서 페이지가 멈춘 것처럼 보였다), 마우스 화면은 머리 줄 '전체 보기' 옆
 * ‹ › 버튼으로 한 장씩 민다. 터치 화면은 손가락으로 밀어 버튼을 숨긴다 (docs/ui-rules.md 7.5 · 3.19, S15P31D110-380).
 * 작성 중 · 주문 가능 견적은 카드 오른쪽 끝 휴지통으로 버린다(08 견적 탭과 같은 확인 창, 5장 108번). 버리면 목록을 다시 불러온다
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
  // 넘치면 더 있는 쪽 끝을 흐린다. 접혀 있으면 폭이 0이라 펼칠 때 다시 잰다
  const edges = useStripEdges(listRef, open ? quotes.length : 0, {
    wheel: false,
  });
  const maskImage = chipStripMask(edges.before, edges.after);
  const overflowing = edges.before || edges.after;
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
            이어 할 견적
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
        {/* 펼친 목록의 할 일 링크(주문하기)와 같은 모양. 접힌 줄은 한 줄로 두려고 펼칠 때만 둔다.
            카드가 넘치면 그 앞에 ‹ › (마우스 화면만) */}
        {open && (
          <div className="ml-auto flex items-center gap-1">
            {overflowing && (
              <StripArrows listId={listId} listRef={listRef} edges={edges} />
            )}
            <Link
              href="/quotes"
              className="ml-1 inline-flex min-h-11 items-center text-label font-semibold whitespace-nowrap text-primary hover:underline"
            >
              전체 보기
            </Link>
          </div>
        )}
      </div>
      <ul
        ref={listRef}
        id={listId}
        hidden={!open}
        // 한 줄로 두어 펼쳐도 아래 '파일 선택' · 입력창이 첫 화면에 남게 하고, 많으면 옆으로 민다.
        // 위아래 여백은 카드 포커스 선이 잘리지 않게 둔다. 스크롤 막대는 숨긴다. ‹ ›를 빠르게 눌러도 카드가 반쯤 잘려 멈추지 않게 카드 앞에 맞춘다 (S15P31D110-344 · -380)
        className="-mx-1 flex snap-x snap-mandatory scroll-px-1 gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none]"
        style={{ maskImage }}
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
 * 카드 줄을 한 장씩 미는 ‹ › (마우스 화면만, 터치 화면은 손가락으로 민다).
 * 끝에 닿은 쪽은 흐리게 두고 눌러도 움직이지 않는다. disabled 대신 aria-disabled라 누른 버튼의 포커스를 잃지 않는다.
 * 움직임 줄이기 설정이면 부드럽게 밀지 않는다 (S15P31D110-380)
 */
function StripArrows({
  listId,
  listRef,
  edges,
}: {
  listId: string;
  listRef: RefObject<HTMLUListElement | null>;
  edges: { before: boolean; after: boolean };
}) {
  const slide = (direction: -1 | 1) => {
    const list = listRef.current;
    if (!list) return;
    const card = list.firstElementChild;
    // 카드 한 장 + 사이 8px
    const step =
      (card ? card.getBoundingClientRect().width : list.clientWidth) + 8;
    const reduce = globalThis.matchMedia?.(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    list.scrollBy({
      left: direction * step,
      behavior: reduce ? 'auto' : 'smooth',
    });
  };
  const arrow = (
    direction: -1 | 1,
    enabled: boolean,
    label: string,
    Icon: typeof ChevronLeft,
  ) => (
    <Button
      variant="quiet"
      size="icon-sm"
      aria-label={label}
      aria-controls={listId}
      aria-disabled={!enabled || undefined}
      onClick={() => {
        if (enabled) slide(direction);
      }}
      className="text-foreground aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent"
    >
      <Icon aria-hidden="true" className="size-4.5" />
    </Button>
  );
  return (
    <div className="flex items-center gap-1 [@media(pointer:coarse)]:hidden">
      {arrow(-1, edges.before, '이전 견적 보기', ChevronLeft)}
      {arrow(1, edges.after, '다음 견적 보기', ChevronRight)}
    </div>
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
 * 최근 견적 카드 한 장. 카드 어디를 눌러도 견적으로 간다.
 * 왼쪽은 견적번호 · 상태와 그 아래 설명, 주문 가능이면 그 오른쪽에 금액(카드 높이 가운데), 오른쪽 끝은 휴지통(작성 중 · 주문 가능)을 둔다.
 * 줄 끝 › 화살표와 '주문하기'는 두지 않는다(카드 전체가 눌리는 자리이고 그 자리를 휴지통이 쓴다, S15P31D110-380).
 * 휴지통의 누르는 영역(44px)은 위아래로 넘치게 두어 카드가 그만큼 높아지지 않게 한다
 */
function RecentQuoteCard({
  quote,
  now,
  onDiscard,
}: {
  quote: QuoteListItem;
  now: number;
  /** 버릴 수 있는 견적(작성 중 · 주문 가능)의 휴지통을 누름. 없으면 휴지통을 두지 않는다 */
  onDiscard?: (quote: QuoteListItem, opener: HTMLElement) => void;
}) {
  const status = shownQuoteStatus(quote, now);
  const note = recentQuoteNote(status, quote);
  const validity = quoteValidity(status, quote.expiresAt, now);
  const expiry = validity && recentExpiryText(validity);
  const discardable = isDiscardableQuote(status) && onDiscard;
  const total = quote.totalWithVat;
  const firstFile = quote.fileNames?.length
    ? quote.fileNames[0] || '이름 없는 파일'
    : null;

  return (
    // 넓은 화면은 세 장, 휴대폰은 한 장(90%)과 다음 장 끝이 보이는 폭 (gap 8px). 안 칸 사이도 8px.
    // 한 카드에서 견적번호가 꺾이면 줄의 모든 카드가 그 높이로 늘어난다. 휴대폰에서도 금액 6자리(128,700원) · 휴지통과 번호가 한 줄에 들어가는 폭이다
    <li className="relative flex shrink-0 basis-[90%] snap-start items-center only:basis-full gap-2 rounded-card bg-card py-2.5 pr-2 pl-3 transition-colors hover:bg-accent/60 sm:basis-[calc((100%-0.5rem)/2)] lg:basis-[calc((100%-1rem)/3)]">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="flex min-w-0 flex-wrap items-center gap-x-3">
          <Link
            href={quoteListPath(quote.quoteNo, status)}
            data-quote-link={quote.quoteNo}
            className="font-mono font-bold tabular-nums after:absolute after:inset-0 after:rounded-card hover:text-primary"
          >
            {quote.quoteNo}
          </Link>
          <QuoteStatusBadge status={status} className="text-label" />
        </p>
        {firstFile && (
          <p className="flex min-w-0 gap-1 text-label">
            <span className="truncate" title={firstFile}>
              {firstFile}
            </span>
            {quote.itemsCount > 1 && (
              <span className="shrink-0">외 {quote.itemsCount - 1}개</span>
            )}
          </p>
        )}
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
      </div>
      {/* 금액은 카드 높이 가운데. 카드를 누르면 05 견적서에서 주문하므로 '주문하기'는 따로 두지 않는다 */}
      {total !== null && (
        <p
          className={cn(
            'shrink-0 font-bold whitespace-nowrap',
            !discardable && 'pr-1',
          )}
        >
          <span className="sr-only">금액 </span>
          <Money amount={total} currency={quote.currency} />
        </p>
      )}
      {discardable && (
        // 글자 사이라 작게(32px) 두고, 누르는 영역(44px)과 함께 카드 높이를 넘치게 둔다
        <span className="-my-1 inline-flex shrink-0">
          <DiscardQuoteButton
            quoteNo={quote.quoteNo}
            size="icon-sm"
            onClick={(opener) => onDiscard(quote, opener)}
          />
        </span>
      )}
    </li>
  );
}
