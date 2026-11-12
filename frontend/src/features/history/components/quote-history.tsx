'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import {
  QUOTE_STATUSES,
  quoteStatusDisplay,
} from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { ItemBoundary } from '@/components/ui/item-boundary';
import { buttonVariants } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import {
  fetchQuotes,
  type QuoteListPage,
} from '@/features/quotes/api/quote-list-api';
import {
  DiscardQuoteButton,
  DiscardQuoteDialog,
  focusAfterDiscard,
  type DiscardTarget,
} from '@/features/quotes/components/discard-quote-dialog';
import {
  isDiscardableQuote,
  missingTotalLabel,
  quoteListPath,
  revisionShortLabel,
  quoteValidity,
  shownQuoteStatus,
  type QuoteListAction,
  type QuoteListItem,
} from '@/features/quotes/utils/quote-list';
import { QuoteValidity } from '@/features/quotes/components/quote-validity';
import { quoteSheetPath } from '@/features/quotes/utils/quote-route';
import { formatKstDate } from '@/lib/format';
import { refocusWithin } from '@/lib/focus';
import { cn } from '@/lib/utils';
import {
  useHistoryList,
  type HistoryListState,
} from '../hooks/use-history-list';
import {
  HISTORY_PAGE_SIZE,
  hasFilters,
  historyHref,
  orderDetailPath,
  parsePage,
  parseQuoteFilters,
  type QuoteFilters,
} from '../utils/history-url';
import { HistoryFilterForm, activeFilterSummary } from './history-filter-form';
import { HistoryHeader } from './history-header';
import {
  HistoryLoadError,
  HistoryLoading,
  HistoryNoResults,
  HistoryResultBar,
  HistoryStatus,
  listCountMessage,
} from './history-states';
import {
  CARD,
  CELL,
  COL,
  HEAD_CELL,
  HistoryTable,
  LINK_ROW,
  NoValue,
  ROW,
  STATUS_TEXT,
  STRETCHED,
} from './history-table';

const STATUS_OPTIONS = QUOTE_STATUSES.map((status) => ({
  value: status,
  label: quoteStatusDisplay(status).label,
}));

/**
 * 08 견적 탭 (F3-06 · F2-08, GET /quotes). 상태 조건 · 페이지는 주소(?status=&page=)에 둔다.
 * 줄(휴대폰은 카드) 어디를 눌러도 견적으로 가고(DRAFT는 02 제작 조건, 주문한 견적은 07 주문 상세, 나머지는 05 · 06 견적서),
 * 줄을 누르면 이어 하거나(작성 중) 주문하러(견적 도착 → 05 견적서) 가므로 '이어 하기' · '주문하기' 버튼은 두지 않는다(S15P31D110-380).
 * 버튼은 줄을 눌러서는 갈 수 없는 곳에만 둔다: 끝난 견적(기간 지남 · 견적 불가) → 새 견적 받기 (S15P31D110-351), 작성 중 · 주문 가능 · 만료 · 견적 불가 → 휴지통(검토 중 · 주문한 견적은 버릴 수 없다)
 */
export function QuoteHistory() {
  const params = useSearchParams();
  const router = useRouter();
  const filters = parseQuoteFilters(params);
  const page = parsePage(params);
  const href = historyHref('/quotes', filters, page);
  const filtered = hasFilters(filters);
  const { state, reload, refresh } = useHistoryList(href, (signal) =>
    fetchQuotes({ ...filters, page, size: HISTORY_PAGE_SIZE }, signal),
  );
  // 견적이 하나도 없으면 조회 조건은 쓸 데가 없어 숨기고 빈 안내만 둔다
  const nothingYet =
    !filtered &&
    page === 1 &&
    state.status === 'ready' &&
    state.data.total === 0;
  // 견적을 버리면 늘린다. 조건을 건 목록이면 탭 건수를 다시 부른다
  const [countsKey, setCountsKey] = useState(0);
  // 버린 뒤 화면 읽기 프로그램에 읽을 말. 조건 · 페이지를 바꾸면 지운다
  const [notice, setNotice] = useState<{ href: string; text: string } | null>(
    null,
  );

  const discarded = async () => {
    // 같은 말을 이어 넣으면 다시 읽지 않아 먼저 비운다(두 번째로 버려도 읽게).
    // 빈 말로 두어 목록을 다시 받는 동안 건수 알림이 끼어들지 않게 한다
    setNotice({ href, text: '' });
    await refresh();
    setCountsKey((key) => key + 1);
    setNotice({ href, text: '견적을 버렸어요' });
  };

  return (
    <div className="grid gap-6 py-6 md:py-8">
      <HistoryHeader
        current="quotes"
        filtered={filtered}
        listTotal={
          !filtered && state.status === 'ready' ? state.data.total : undefined
        }
        countsKey={countsKey}
      />
      {/* 상태 칸 하나라 폼은 다시 만들지 않는다. 상태는 폼이 주소와 맞춘다 */}
      {!nothingYet && (
        <HistoryFilterForm
          label="견적 조회 조건"
          statusOptions={STATUS_OPTIONS}
          values={filters}
          onSearch={(values) =>
            router.push(
              historyHref(
                '/quotes',
                parseQuoteFilters(new URLSearchParams(values)),
              ),
            )
          }
        />
      )}
      <QuoteResults
        state={state}
        reload={reload}
        filters={filters}
        page={page}
        notice={notice?.href === href ? notice.text : null}
        onDiscarded={discarded}
        onStale={refresh}
      />
    </div>
  );
}

function QuoteResults({
  state,
  reload,
  filters,
  page,
  notice,
  onDiscarded,
  onStale,
}: {
  state: HistoryListState<QuoteListPage>;
  reload: () => void;
  filters: QuoteFilters;
  page: number;
  /** 화면 읽기 프로그램에 읽을 처리 결과 (예: 견적을 버렸어요). 없으면 받은 건수를 읽는다 */
  notice: string | null;
  /** 견적을 버렸다. 목록 · 건수를 맞춘 뒤 끝난다 */
  onDiscarded: () => Promise<void>;
  /** 버리려던 견적이 바뀌었다(409). 목록을 맞춘 뒤 끝난다 */
  onStale: () => Promise<void>;
}) {
  const loadingLabel = '견적 목록을 불러오는 중이에요';
  const [target, setTarget] = useState<DiscardTarget | null>(null);
  const opened = useRef<DiscardTarget | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const items = state.status === 'ready' ? state.data.items : [];

  const openDiscard = (quote: QuoteListItem, opener: HTMLElement | null) => {
    const next = {
      quote,
      index: items.findIndex((item) => item.quoteNo === quote.quoteNo),
      opener,
    };
    opened.current = next;
    setTarget(next);
  };

  // 연 버튼 · 같은 자리의 견적번호로 옮기고, 목록이 비었으면(빈 안내 · 목록 실패) 그 안의 버튼으로 (docs/ui-rules.md 10.2)
  const focusAfterClose = (event: Event) => {
    const closed = opened.current;
    opened.current = null;
    if (!closed) return;
    event.preventDefault();
    const list = listRef.current;
    if (!focusAfterDiscard(closed, list, items) && list) refocusWithin(list);
  };

  return (
    <>
      <HistoryStatus
        message={
          state.status === 'loading'
            ? loadingLabel
            : (notice ??
              (state.status === 'ready'
                ? listCountMessage('견적', state.data.total)
                : ''))
        }
      />
      {state.status === 'loading' && <HistoryLoading label={loadingLabel} />}
      <div ref={listRef} className="contents">
        {state.status === 'error' && (
          <HistoryLoadError
            message="견적 목록을 불러오지 못했어요"
            onRetry={reload}
          />
        )}
        {state.status === 'ready' && (
          <QuoteList
            data={state.data}
            loadedAt={state.loadedAt}
            filters={filters}
            page={page}
            onDiscard={openDiscard}
          />
        )}
      </div>
      <DiscardQuoteDialog
        quote={target?.quote ?? null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        onDiscarded={async () => {
          await onDiscarded();
          setTarget(null);
        }}
        onStale={onStale}
        onCloseAutoFocus={focusAfterClose}
      />
    </>
  );
}

/** 견적의 휴지통을 누름. opener는 누른 버튼(닫힌 뒤 포커스를 돌려줄 곳) */
type OnDiscard = (quote: QuoteListItem, opener: HTMLElement | null) => void;

function QuoteList({
  data,
  loadedAt,
  filters,
  page,
  onDiscard,
}: {
  data: QuoteListPage;
  loadedAt: number;
  filters: QuoteFilters;
  page: number;
  onDiscard: OnDiscard;
}) {
  const { items, size, total } = data;
  if (items.length === 0) {
    return (
      <HistoryNoResults
        noun="견적"
        emptyTitle="아직 받은 견적이 없어요"
        page={page}
        total={total}
        filtered={hasFilters(filters)}
        conditions={activeFilterSummary(filters, STATUS_OPTIONS)}
        resetHref="/quotes"
        firstPageHref={historyHref('/quotes', filters)}
      />
    );
  }
  return (
    <>
      {/* 조건을 건 목록은 위에 건수 · 조건 · 조건 지우기를 붙여 둔다 (주문 탭과 같다) */}
      <div className="grid gap-3">
        {hasFilters(filters) && (
          <HistoryResultBar
            total={total}
            conditions={activeFilterSummary(filters, STATUS_OPTIONS)}
            resetHref="/quotes"
            // 휴대폰에서도 바로 위 상태 칸이 조건을 보인다
            conditionsOnPhone={false}
          />
        )}
        <HistoryTable
          caption="견적 목록"
          // 고정 칸(번호 · 상태 · 날짜 · 유효기간 · 금액 · 할 일)이 936px라 품목 칸이 남게 넓힌다
          minWidthClassName="min-w-6xl"
          cards={items.map((quote, index) => (
            <ItemBoundary
              key={quote.quoteNo ?? index}
              resetKey={quote}
              fallback={<BrokenQuoteCard quoteNo={quote.quoteNo} />}
            >
              <QuoteCard quote={quote} now={loadedAt} onDiscard={onDiscard} />
            </ItemBoundary>
          ))}
        >
          {/* 칸 너비를 주문 탭과 같게 고정해 탭을 바꿔도 금액 · 할 일 칸이 움직이지 않는다. 품목은 남은 칸.
            번호 · 품목은 왼쪽, 상태 · 날짜 · 유효기간은 가운데, 금액은 오른쪽. 품목(건수)은 주문 탭처럼 금액 앞에 둔다.
            차수는 대부분 첫 견적이라 칸을 두지 않고 2번째부터 번호 아래에 쓴다 (docs/screens.md 5장 26 · 108번, S15P31D110-351) */}
          <colgroup>
            <col className={COL.number} />
            <col />
            <col className={COL.status} />
            <col className={COL.date} />
            <col className={COL.date2} />
            <col className="w-16" />
            <col className={COL.amount} />
            <col className={COL.action} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={HEAD_CELL}>
                견적번호
              </th>
              <th scope="col" className={HEAD_CELL}>
                파일 이름
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                상태
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                생성일
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                주문 기한
              </th>
              <th scope="col" className={HEAD_CELL}>
                품목
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-right')}>
                금액
                <span className="block text-caption font-normal">VAT 포함</span>
              </th>
              <th scope="col" className={HEAD_CELL}>
                <span className="sr-only">할 일</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((quote, index) => (
              <ItemBoundary
                key={quote.quoteNo ?? index}
                resetKey={quote}
                fallback={<BrokenQuoteRow quoteNo={quote.quoteNo} />}
              >
                <QuoteRow quote={quote} now={loadedAt} onDiscard={onDiscard} />
              </ItemBoundary>
            ))}
          </tbody>
        </HistoryTable>
      </div>
      <Pagination
        page={page}
        size={size}
        total={total}
        hrefFor={(number) => historyHref('/quotes', filters, number)}
      />
    </>
  );
}

/**
 * 끝난 견적(기간 지남 · 견적 불가)의 다음 할 일: 새 견적 받기(견적 시작). 주문 탭의 끝난 주문처럼 줄마다 다음 길을 둔다.
 * 같은 파일로 다시 받는 API는 견적에 없어 새로 올린다 (S15P31D110-351)
 */
function endedQuoteAction(
  status: QuoteListItem['status'],
): QuoteListAction | null {
  if (status === 'EXPIRED' || status === 'REJECTED') {
    return { label: '새 견적 받기', href: '/quote/new', primary: false };
  }
  return null;
}

// 한 줄에 보일 값. 표와 카드가 같이 쓴다
function quoteRowView(quote: QuoteListItem, now: number) {
  const status = shownQuoteStatus(quote, now);
  return {
    status,
    // 끝난 견적(주문됨 · 만료)은 줄 전체를 흐리게 두어 진행 중인 견적이 먼저 보이게 한다
    ended: quoteStatusDisplay(status).tone === 'muted',
    // 주문한 견적은 그 주문(07)으로 연다. 고객이 보러 오는 것은 견적서보다 주문 진행이다 (docs/screens.md 5장 97번)
    href: quote.orderNo
      ? orderDetailPath(quote.orderNo)
      : quoteListPath(quote.quoteNo, status),
    orderNo: quote.orderNo,
    // 이어 하기 · 주문하기는 줄을 눌러 간다. 줄과 다른 곳으로 가는 새 견적 받기만 버튼으로 둔다 (S15P31D110-380)
    action: endedQuoteAction(status),
    // 작성 중 · 주문 가능 · 만료 · 견적 불가는 버릴 수 있다. 검토 중 · 주문한 견적은 둔다 (DELETE /quotes/{quoteNo})
    discardable: isDiscardableQuote(status),
    // 첫 견적이 대부분이라 2번째부터만 보인다 ('2번째 견적', 견적서와 같은 말)
    revision:
      quote.revisionNo !== null && quote.revisionNo > 1
        ? `${revisionShortLabel(quote.revisionNo)} 견적`
        : null,
    // 품목 수는 파일 이름과 함께 보인다(뺀 품목 제외)
    items: quote.itemsCount > 0 ? `${quote.itemsCount}건` : null,
    validity: quoteValidity(status, quote.expiresAt, now),
    missingTotal: missingTotalLabel(status),
  };
}

function QuoteRow({
  quote,
  now,
  onDiscard,
}: {
  quote: QuoteListItem;
  now: number;
  onDiscard: OnDiscard;
}) {
  const view = quoteRowView(quote, now);
  return (
    <tr className={cn(ROW, LINK_ROW, view.ended && 'text-muted-foreground')}>
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <QuoteNoLink
          quoteNo={quote.quoteNo}
          orderNo={view.orderNo}
          href={view.href}
          stretched
        />
        {view.revision && (
          <span className="mt-1 block text-label whitespace-nowrap text-muted-foreground">
            {view.revision}
          </span>
        )}
        {view.orderNo && (
          <OrderNoNote orderNo={view.orderNo} className="mt-1" />
        )}
      </th>
      <td className={cn(CELL, 'min-w-0')}>
        <QuoteFileNames quote={quote} />
      </td>
      <td className={cn(CELL, 'text-center')}>
        <QuoteStatusBadge status={view.status} className={STATUS_TEXT} />
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        {formatKstDate(quote.createdAt)}
      </td>
      <td className={cn(CELL, 'text-center')}>
        {view.validity ? (
          <QuoteValidity validity={view.validity} className={STATUS_TEXT} />
        ) : (
          <NoValue />
        )}
      </td>
      <td className={cn(CELL, 'whitespace-nowrap tabular-nums')}>
        {view.items ?? <NoValue />}
      </td>
      <td className={cn(CELL, 'text-right')}>
        <QuoteTotal quote={quote} missingTotal={view.missingTotal} />
      </td>
      <td className={CELL}>
        {(view.action || view.discardable) && (
          // 줄 전체를 덮는 견적번호 링크 위에 둔다
          <div className="relative flex items-center justify-end gap-2">
            {view.action && (
              <QuoteActionLink quoteNo={quote.quoteNo} action={view.action} />
            )}
            {view.discardable && (
              <DiscardQuoteButton
                quoteNo={quote.quoteNo}
                onClick={(opener) => onDiscard(quote, opener)}
              />
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

/** 좁은 화면의 견적 한 건. 카드 어디를 눌러도 견적으로 가고, 할 일이 있으면 아래에 버튼을 둔다 */
function QuoteCard({
  quote,
  now,
  onDiscard,
}: {
  quote: QuoteListItem;
  now: number;
  onDiscard: OnDiscard;
}) {
  const view = quoteRowView(quote, now);
  return (
    <li
      className={cn(
        CARD,
        'relative transition-colors hover:bg-secondary',
        view.ended && 'text-muted-foreground',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <QuoteNoLink
          quoteNo={quote.quoteNo}
          orderNo={view.orderNo}
          href={view.href}
          stretched
        />
        {/* 금액이 없으면(작성 중 · 반려 등) 오른쪽 위 칸을 비운다. 굵은 '—'가 접기 버튼처럼 보였다 */}
        {(quote.totalWithVat !== null || view.missingTotal) && (
          <p className="font-bold whitespace-nowrap">
            <span className="sr-only">금액 </span>
            <QuoteTotal quote={quote} missingTotal={view.missingTotal} />
          </p>
        )}
      </div>
      <QuoteFileNames quote={quote} />
      {/* 상태는 번호 바로 아래 줄. 주문 카드와 같은 자리라 카드마다 줄바꿈이 달라지지 않는다.
          버릴 수 있는 견적(작성 중 · 주문 가능 · 만료 · 견적 불가)이면 그 줄 오른쪽 끝에 휴지통(누르는 영역은 위아래로 넘쳐 카드가 높아지지 않는다, S15P31D110-380) */}
      <div className="flex min-h-6 items-center justify-between gap-3">
        <p>
          <QuoteStatusBadge status={view.status} className={STATUS_TEXT} />
        </p>
        {view.discardable && (
          <div className="relative -my-2.5 -mr-2">
            <DiscardQuoteButton
              quoteNo={quote.quoteNo}
              onClick={(opener) => onDiscard(quote, opener)}
            />
          </div>
        )}
      </div>
      <p className="text-label text-muted-foreground tabular-nums">
        {formatKstDate(quote.createdAt)}
        {view.items && ` · 품목 ${view.items}`}
        {view.revision && ` · ${view.revision}`}
        {/* 만료일은 상태(만료)와 겹쳐 카드에는 남은 날만 보인다 */}
        {view.validity && !view.validity.ended && (
          <>
            {' · '}
            <span className="sr-only">주문 기한 </span>
            <QuoteValidity validity={view.validity} className={STATUS_TEXT} />
          </>
        )}
      </p>
      {view.orderNo && <OrderNoNote orderNo={view.orderNo} />}
      {view.action && (
        // 새 견적 받기는 줄 폭을 쓴다
        <div className="relative mt-1 flex">
          <QuoteActionLink
            quoteNo={quote.quoteNo}
            action={view.action}
            className="flex-1"
          />
        </div>
      )}
    </li>
  );
}

// 줄 하나를 그리지 못했을 때(응답 칸이 빠짐 등). 견적번호가 있으면 견적서로 갈 수 있게 남긴다
const BROKEN_TEXT = '일부 정보를 불러오지 못했어요';

function QuoteFileNames({ quote }: { quote: QuoteListItem }) {
  const names = quote.fileNames?.map((name) => name || '이름 없는 파일');
  return names?.length ? (
    <MiddleTruncate text={names.join(', ')} className="min-w-0 text-label" />
  ) : (
    <NoValue />
  );
}

function BrokenQuoteNo({ quoteNo }: { quoteNo: unknown }) {
  return typeof quoteNo === 'string' && quoteNo ? (
    <QuoteNoLink
      quoteNo={quoteNo}
      orderNo={null}
      href={quoteSheetPath(quoteNo)}
    />
  ) : (
    <span className="font-bold">견적</span>
  );
}

function BrokenQuoteRow({ quoteNo }: { quoteNo: unknown }) {
  return (
    <tr className={ROW}>
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <BrokenQuoteNo quoteNo={quoteNo} />
      </th>
      <td colSpan={7} className={cn(CELL, 'text-muted-foreground')}>
        {BROKEN_TEXT}
      </td>
    </tr>
  );
}

function BrokenQuoteCard({ quoteNo }: { quoteNo: unknown }) {
  return (
    <li className={CARD}>
      <BrokenQuoteNo quoteNo={quoteNo} />
      <p className="text-label text-muted-foreground">{BROKEN_TEXT}</p>
    </li>
  );
}

/** 견적번호 링크(주문한 견적은 그 주문으로). stretched면 감싼 줄 · 카드 전체를 덮는다(안의 버튼은 그 위에 둔다) */
function QuoteNoLink({
  quoteNo,
  orderNo,
  href,
  stretched = false,
}: {
  quoteNo: string;
  /** 주문한 견적이면 그 주문번호. 링크가 주문으로 가니 화면 읽기 프로그램에 함께 읽힌다 */
  orderNo: string | null;
  href: string;
  stretched?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-label={orderNo ? `${quoteNo} 주문 ${orderNo}` : undefined}
      data-quote-link={quoteNo}
      className={cn(
        'font-mono font-bold whitespace-nowrap tabular-nums underline underline-offset-4 hover:text-primary',
        stretched && STRETCHED,
      )}
    >
      {quoteNo}
    </Link>
  );
}

/** 주문한 견적의 주문번호 '주문 ORD-…'. 견적번호(카드 전체)가 이 주문으로 열린다 */
function OrderNoNote({
  orderNo,
  className,
}: {
  orderNo: string;
  className?: string;
}) {
  // 견적번호 링크 이름에 주문번호가 들어 있어 화면 읽기 프로그램에는 다시 읽히지 않게 한다
  return (
    <span
      aria-hidden="true"
      className={cn(
        'block text-label whitespace-nowrap text-muted-foreground',
        className,
      )}
    >
      주문 <span className="font-mono tabular-nums">{orderNo}</span>
    </span>
  );
}

/** 금액(VAT 포함 합계). 가격이 정해지지 않았으면 검토 중은 '검토 후 확정', 나머지는 '—' */
function QuoteTotal({
  quote,
  missingTotal,
}: {
  quote: QuoteListItem;
  missingTotal: string | null;
}) {
  if (quote.totalWithVat !== null) {
    return <Money amount={quote.totalWithVat} currency={quote.currency} />;
  }
  return missingTotal ?? <NoValue />;
}

/** 할 일 버튼: 주문하기(05-3) · 이어 하기(02) */
function QuoteActionLink({
  quoteNo,
  action,
  className,
}: {
  quoteNo: string;
  action: QuoteListAction;
  className?: string;
}) {
  return (
    <Link
      href={action.href}
      aria-label={`${quoteNo} ${action.label}`}
      className={buttonVariants({
        variant: action.primary ? 'primary' : 'secondary',
        className,
      })}
    >
      {action.label}
    </Link>
  );
}
