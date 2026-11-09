'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { QuoteStatusBadge } from '@/components/status/status-badge';
import {
  QUOTE_STATUSES,
  quoteStatusDisplay,
} from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { buttonVariants } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import {
  fetchQuotes,
  type QuoteListPage,
} from '@/features/quotes/api/quote-list-api';
import {
  missingTotalLabel,
  quoteListAction,
  quoteListPath,
  revisionShortLabel,
  quoteValidity,
  shownQuoteStatus,
  type QuoteListAction,
  type QuoteListItem,
} from '@/features/quotes/utils/quote-list';
import { QuoteValidity } from '@/features/quotes/components/quote-validity';
import { formatKstDate } from '@/lib/format';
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
import { HistoryFilterForm } from './history-filter-form';
import { HistoryHeader } from './history-header';
import {
  HistoryLoadError,
  HistoryLoading,
  HistoryNoResults,
  HistoryStatus,
} from './history-states';
import {
  CARD,
  CELL,
  HEAD_CELL,
  HistoryTable,
  NoValue,
  ROW,
  STATUS_TEXT,
} from './history-table';

const STATUS_OPTIONS = QUOTE_STATUSES.map((status) => ({
  value: status,
  label: quoteStatusDisplay(status).label,
}));

/**
 * 08 견적 탭 (F3-06 · F2-08, GET /quotes). 상태 조건 · 페이지는 주소(?status=&page=)에 둔다.
 * 견적번호(휴대폰은 카드 전체)는 견적으로 가고(DRAFT는 02 제작 조건, 주문한 견적은 07 주문 상세, 나머지는 05 · 06 견적서),
 * 버튼은 할 일이 있는 견적에만 둔다: 견적 도착 → 주문하기(05-3), 작성 중 → 이어 하기 (docs/screens.md 5장 26번)
 */
export function QuoteHistory() {
  const params = useSearchParams();
  const router = useRouter();
  const filters = parseQuoteFilters(params);
  const page = parsePage(params);
  const href = historyHref('/quotes', filters, page);
  const filtered = hasFilters(filters);
  const { state, reload } = useHistoryList(href, (signal) =>
    fetchQuotes({ ...filters, page, size: HISTORY_PAGE_SIZE }, signal),
  );

  return (
    <div className="grid gap-6 py-6 md:py-8">
      <HistoryHeader
        current="quotes"
        filtered={filtered}
        listTotal={
          !filtered && state.status === 'ready' ? state.data.total : undefined
        }
      />
      {/* 상태 칸 하나라 폼은 다시 만들지 않는다. 상태는 폼이 주소와 맞춘다 */}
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
      <QuoteResults
        state={state}
        reload={reload}
        filters={filters}
        page={page}
      />
    </div>
  );
}

function QuoteResults({
  state,
  reload,
  filters,
  page,
}: {
  state: HistoryListState<QuoteListPage>;
  reload: () => void;
  filters: QuoteFilters;
  page: number;
}) {
  const loadingLabel = '견적 목록을 불러오는 중이에요';
  return (
    <>
      <HistoryStatus message={state.status === 'loading' ? loadingLabel : ''} />
      {state.status === 'loading' && <HistoryLoading label={loadingLabel} />}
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
        />
      )}
    </>
  );
}

function QuoteList({
  data,
  loadedAt,
  filters,
  page,
}: {
  data: QuoteListPage;
  loadedAt: number;
  filters: QuoteFilters;
  page: number;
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
        resetHref="/quotes"
        firstPageHref={historyHref('/quotes', filters)}
      />
    );
  }
  return (
    <>
      <HistoryTable
        caption="견적 목록"
        cards={items.map((quote) => (
          <QuoteCard key={quote.quoteNo} quote={quote} now={loadedAt} />
        ))}
      >
        {/* 칸 너비를 고정해 줄마다 간격이 같게 한다. 할 일 버튼은 남은 칸.
            번호는 왼쪽, 상태 · 날짜 · 차수 · 유효기간은 가운데, 금액은 오른쪽 (docs/screens.md 5장 26번) */}
        <colgroup>
          <col className="w-1/6" />
          <col className="w-1/8" />
          <col className="w-1/6" />
          <col className="w-1/12" />
          <col className="w-1/6" />
          <col className="w-1/6" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className={HEAD_CELL}>
              견적번호
            </th>
            <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
              상태
            </th>
            <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
              생성일
            </th>
            <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
              차수
            </th>
            <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
              유효기간
            </th>
            <th scope="col" className={cn(HEAD_CELL, 'text-right')}>
              합계
              <span className="block text-caption font-normal">VAT 포함</span>
            </th>
            <th scope="col" className={HEAD_CELL}>
              <span className="sr-only">할 일</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((quote) => (
            <QuoteRow key={quote.quoteNo} quote={quote} now={loadedAt} />
          ))}
        </tbody>
      </HistoryTable>
      <Pagination
        page={page}
        size={size}
        total={total}
        hrefFor={(number) => historyHref('/quotes', filters, number)}
      />
    </>
  );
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
    action: quoteListAction(quote.quoteNo, status),
    revision: revisionShortLabel(quote.revisionNo),
    validity: quoteValidity(status, quote.expiresAt, now),
    missingTotal: missingTotalLabel(status),
  };
}

function QuoteRow({ quote, now }: { quote: QuoteListItem; now: number }) {
  const view = quoteRowView(quote, now);
  return (
    <tr className={cn(ROW, view.ended && 'text-muted-foreground')}>
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <QuoteNoLink
          quoteNo={quote.quoteNo}
          orderNo={view.orderNo}
          href={view.href}
        />
        {view.orderNo && (
          <OrderNoNote orderNo={view.orderNo} className="mt-1" />
        )}
      </th>
      <td className={cn(CELL, 'text-center')}>
        <QuoteStatusBadge status={view.status} className={STATUS_TEXT} />
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        {formatKstDate(quote.createdAt)}
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        {view.revision ?? <NoValue />}
      </td>
      <td className={cn(CELL, 'text-center')}>
        {view.validity ? (
          <QuoteValidity validity={view.validity} className={STATUS_TEXT} />
        ) : (
          <NoValue />
        )}
      </td>
      <td className={cn(CELL, 'text-right')}>
        <QuoteTotal quote={quote} missingTotal={view.missingTotal} />
      </td>
      <td className={CELL}>
        {view.action && (
          <div className="flex justify-end">
            <QuoteActionLink quoteNo={quote.quoteNo} action={view.action} />
          </div>
        )}
      </td>
    </tr>
  );
}

/** 좁은 화면의 견적 한 건. 카드 어디를 눌러도 견적으로 가고, 할 일이 있으면 아래에 버튼을 둔다 */
function QuoteCard({ quote, now }: { quote: QuoteListItem; now: number }) {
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
        <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <QuoteNoLink
            quoteNo={quote.quoteNo}
            orderNo={view.orderNo}
            href={view.href}
            stretched
          />
          <QuoteStatusBadge status={view.status} className={STATUS_TEXT} />
        </p>
        <p className="font-bold whitespace-nowrap">
          <span className="sr-only">합계 </span>
          <QuoteTotal quote={quote} missingTotal={view.missingTotal} />
        </p>
      </div>
      <p className="flex flex-wrap items-center gap-x-2 text-label text-muted-foreground tabular-nums">
        {formatKstDate(quote.createdAt)}
        {view.revision && ` · ${view.revision}`}
        {/* 만료일은 상태(만료)와 겹쳐 카드에는 남은 날만 보인다 */}
        {view.validity && !view.validity.ended && (
          <>
            <span aria-hidden="true">·</span>
            <span className="sr-only">유효기간</span>
            <QuoteValidity validity={view.validity} className={STATUS_TEXT} />
          </>
        )}
      </p>
      {view.orderNo && <OrderNoNote orderNo={view.orderNo} />}
      {view.action && (
        <div className="relative mt-1 flex [&>*]:flex-1">
          <QuoteActionLink quoteNo={quote.quoteNo} action={view.action} />
        </div>
      )}
    </li>
  );
}

/** 견적번호 링크(주문한 견적은 그 주문으로). stretched면 감싼 카드 전체를 덮는다(카드 안 버튼은 그 위에 둔다) */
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
      className={cn(
        'font-mono font-bold whitespace-nowrap tabular-nums underline underline-offset-4 hover:text-primary',
        stretched && 'after:absolute after:inset-0 after:rounded-card',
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

/** 합계(VAT 포함). 가격이 정해지지 않았으면 검토 중은 '검토 후 확정', 나머지는 '—' */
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
}: {
  quoteNo: string;
  action: QuoteListAction;
}) {
  return (
    <Link
      href={action.href}
      aria-label={`${quoteNo} ${action.label}`}
      className={buttonVariants({
        variant: action.primary ? 'primary' : 'secondary',
      })}
    >
      {action.label}
    </Link>
  );
}
