'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { OrderProgressStatus } from '@/components/status/status-badge';
import {
  ORDER_STATUSES,
  awaitsDeposit,
  orderStatusDisplay,
  paymentStatusDisplay,
} from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import { buttonVariants } from '@/components/ui/button';
import { ItemBoundary } from '@/components/ui/item-boundary';
import { MiddleTruncate } from '@/components/ui/middle-truncate';
import { Pagination } from '@/components/ui/pagination';
import {
  fetchOrders,
  type OrderListPage,
  type OrderSummary,
} from '@/features/orders/api/order-list-api';
import { formatKstDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  useHistoryList,
  type HistoryListState,
} from '../hooks/use-history-list';
import {
  HISTORY_PAGE_SIZE,
  UNPAID_FILTER,
  hasFilters,
  historyHref,
  orderDetailPath,
  orderFiltersFromForm,
  parseOrderFilters,
  parsePage,
  type OrderFilters,
} from '../utils/history-url';
import {
  orderDue,
  orderItemsSummary,
  orderPaymentDue,
  type OrderDue,
  type PaymentDue,
} from '../utils/order-summary';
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
import { OrderRequoteButton } from './order-requote-button';

// 고객이 할 일인 입금 대기를 맨 앞에. 결제 전에 취소 · 반려된 주문도 결제 전이라 함께 나온다 (docs/screens.md 5장 26번)
const STATUS_OPTIONS = [
  { value: UNPAID_FILTER, label: paymentStatusDisplay(UNPAID_FILTER).label },
  ...ORDER_STATUSES.map((status) => ({
    value: status,
    label: orderStatusDisplay(status).label,
  })),
];

/**
 * 08 주문 탭 (F3-06, GET /orders). 조건 · 페이지는 주소(?status=&paymentStatus=&from=&to=&q=&page=)에 두어 뒤로 가기 · 새로고침에도 남는다.
 * 줄마다 품목(첫 파일 이름 · 수량 합계)과 예상 납기(발송했으면 발송일)를, 입금 대기 주문은 상태 아래에 입금 기한을 보인다.
 * 줄(휴대폰은 카드) 어디를 눌러도 07 주문 상세로 간다. 할 일 칸에는 입금 전 주문의 '입금하기'(주문 상세의 입금 계좌로)와
 * 끝난 주문(발송 · 취소 · 반려)의 '다시 견적 받기'(POST /orders/{orderNo}/reorder)를 둔다 (docs/screens.md 5장 26번)
 */
export function OrderHistory() {
  const params = useSearchParams();
  const router = useRouter();
  const filters = parseOrderFilters(params);
  const page = parsePage(params);
  const href = historyHref('/orders', filters, page);
  // 기간 · 검색이 주소에서 바뀌면(뒤로 가기 · 필터 초기화) 폼을 그 값으로 다시 만든다.
  // 상태 · 페이지만 바뀔 때는 두어 고르던 상태 칸의 포커스와 휴대폰의 펼침이 남는다
  const formKey = [filters.from, filters.to, filters.q].join('|');
  const filtered = hasFilters(filters);
  const { state, reload } = useHistoryList(href, (signal) =>
    fetchOrders({ ...filters, page, size: HISTORY_PAGE_SIZE }, signal),
  );
  // 주문이 하나도 없으면 조회 조건은 쓸 데가 없어 숨기고 빈 안내만 둔다
  const nothingYet =
    !filtered &&
    page === 1 &&
    state.status === 'ready' &&
    state.data.total === 0;

  return (
    <div className="grid gap-6 py-6 md:py-8">
      <HistoryHeader
        current="orders"
        filtered={filtered}
        listTotal={
          !filtered && state.status === 'ready' ? state.data.total : undefined
        }
      />
      {!nothingYet && (
        <HistoryFilterForm
          key={formKey}
          label="주문 조회 조건"
          statusOptions={STATUS_OPTIONS}
          values={formValues(filters)}
          withPeriodAndSearch
          onSearch={(values) =>
            router.push(historyHref('/orders', orderFiltersFromForm(values)))
          }
        />
      )}
      <OrderResults
        state={state}
        reload={reload}
        filters={filters}
        page={page}
      />
    </div>
  );
}

/** 주소의 조건을 폼 칸 값으로. 주문 상태와 결제 대기는 한 칸(상태)에 담는다 */
function formValues(filters: OrderFilters) {
  return {
    status: filters.paymentStatus ?? filters.status,
    from: filters.from,
    to: filters.to,
    q: filters.q,
  };
}

function OrderResults({
  state,
  reload,
  filters,
  page,
}: {
  state: HistoryListState<OrderListPage>;
  reload: () => void;
  filters: OrderFilters;
  page: number;
}) {
  const loadingLabel = '주문 목록을 불러오는 중이에요';
  return (
    <>
      <HistoryStatus
        message={
          state.status === 'loading'
            ? loadingLabel
            : state.status === 'ready'
              ? listCountMessage('주문', state.data.total)
              : ''
        }
      />
      {state.status === 'loading' && <HistoryLoading label={loadingLabel} />}
      {state.status === 'error' && (
        <HistoryLoadError
          message="주문 목록을 불러오지 못했어요"
          onRetry={reload}
        />
      )}
      {state.status === 'ready' && (
        <OrderList data={state.data} filters={filters} page={page} />
      )}
    </>
  );
}

function OrderList({
  data,
  filters,
  page,
}: {
  data: OrderListPage;
  filters: OrderFilters;
  page: number;
}) {
  const { items, size, total } = data;
  if (items.length === 0) {
    return (
      <HistoryNoResults
        noun="주문"
        emptyTitle="아직 주문한 내역이 없어요"
        page={page}
        total={total}
        filtered={hasFilters(filters)}
        conditions={activeFilterSummary(formValues(filters), STATUS_OPTIONS)}
        resetHref="/orders"
        firstPageHref={historyHref('/orders', filters)}
      />
    );
  }
  const filtered = hasFilters(filters);
  return (
    <>
      {/* 조건을 건 목록은 위에 건수 · 조건 · 조건 지우기를 붙여 둔다 */}
      <div className="grid gap-3">
        {filtered && (
          <HistoryResultBar
            total={total}
            conditions={activeFilterSummary(
              formValues(filters),
              STATUS_OPTIONS,
            )}
            resetHref="/orders"
            conditionsOnPhone={false}
          />
        )}
        <HistoryTable
          caption="주문 목록"
          minWidthClassName="min-w-6xl"
          cards={items.map((order, index) => (
            <ItemBoundary
              key={order.orderNo ?? index}
              resetKey={order}
              fallback={<BrokenOrderCard orderNo={order.orderNo} />}
            >
              <OrderCard order={order} />
            </ItemBoundary>
          ))}
        >
          {/* 칸 너비를 고정해 줄마다 간격이 같게 한다(견적 탭과 같은 너비). 품목은 남은 칸, 마지막은 할 일 칸.
            번호 · 상태 · 날짜 · 금액 순이고 품목은 금액 앞에 둔다(와이어프레임 08처럼 수량과 금액을 함께 읽는다).
            번호 · 품목은 왼쪽, 상태 · 날짜는 가운데, 금액은 오른쪽 (docs/screens.md 5장 26 · 98번) */}
          <colgroup>
            <col className={COL.number} />
            <col className={COL.status} />
            <col className={COL.date} />
            <col className={COL.date2} />
            <col />
            <col className={COL.amount} />
            <col className={COL.action} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={HEAD_CELL}>
                주문번호
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                상태
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                주문일
              </th>
              <th scope="col" className={cn(HEAD_CELL, 'text-center')}>
                예상 납기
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
            {items.map((order, index) => (
              <ItemBoundary
                key={order.orderNo ?? index}
                resetKey={order}
                fallback={<BrokenOrderRow orderNo={order.orderNo} />}
              >
                <OrderRow order={order} />
              </ItemBoundary>
            ))}
          </tbody>
        </HistoryTable>
      </div>
      <Pagination
        page={page}
        size={size}
        total={total}
        hrefFor={(number) => historyHref('/orders', filters, number)}
      />
    </>
  );
}

// 끝난 주문(발송 · 취소)은 줄 전체를 흐리게 두어 진행 중인 주문이 먼저 보이게 한다 (견적 탭과 같다)
function isEnded(order: OrderSummary) {
  return orderStatusDisplay(order.status).tone === 'muted';
}

// 다시 견적을 받을 수 있게 버튼을 두는 주문: 끝난 주문(발송 · 취소 · 반려).
// API는 상태와 상관없이 받지만, 목록에서는 다음 할 일이 없는 줄에만 둔다
const REQUOTE_STATUSES = new Set<OrderSummary['status']>([
  'SHIPPED',
  'CANCELLED',
  'REJECTED',
]);
/**
 * 고객이 할 일이 있는 주문: 진행 중인데 입금 전(상태 칩 '입금 대기'와 같은 판단, status-display.ts awaitsDeposit).
 * 입금 계좌는 주문 상세 제목 바로 아래에 있어 그리로 보낸다
 */
function needsDeposit(order: OrderSummary) {
  return awaitsDeposit(order.status, order.paymentStatus);
}

/** 할 일 칸: 입금 전이면 입금하기(주 버튼, 견적 탭의 주문하기와 같다), 끝난 주문이면 다시 견적 받기 */
function OrderAction({
  order,
  className,
}: {
  order: OrderSummary;
  className?: string;
}) {
  if (needsDeposit(order)) {
    return (
      <Link
        href={orderDetailPath(order.orderNo)}
        aria-label={`${order.orderNo} 입금하기`}
        className={buttonVariants({ variant: 'primary', className })}
      >
        입금하기
      </Link>
    );
  }
  if (REQUOTE_STATUSES.has(order.status)) {
    return <OrderRequoteButton orderNo={order.orderNo} className={className} />;
  }
  return null;
}

function hasAction(order: OrderSummary) {
  return needsDeposit(order) || REQUOTE_STATUSES.has(order.status);
}

function OrderRow({ order }: { order: OrderSummary }) {
  const paymentDue = orderPaymentDue(order);
  return (
    <tr
      className={cn(ROW, LINK_ROW, isEnded(order) && 'text-muted-foreground')}
    >
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <OrderNoLink orderNo={order.orderNo} stretched />
      </th>
      <td className={cn(CELL, 'text-center')}>
        <OrderProgressStatus
          status={order.status}
          paymentStatus={order.paymentStatus}
          className={STATUS_TEXT}
        />
        {paymentDue && (
          <PaymentDueText
            due={paymentDue}
            className="mt-1 block text-caption"
          />
        )}
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        {formatKstDate(order.createdAt)}
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        <OrderDueText order={order} />
      </td>
      <td className={CELL}>
        <OrderItems order={order} stacked />
      </td>
      {/* 통화는 원화만 (정의서 9.2) */}
      <td className={cn(CELL, 'text-right')}>
        <Money amount={order.chargeAmount} />
      </td>
      <td className={CELL}>
        {hasAction(order) && (
          // 줄 전체를 덮는 주문번호 링크 위에 둔다
          <div className="relative flex justify-end">
            <OrderAction order={order} />
          </div>
        )}
      </td>
    </tr>
  );
}

/**
 * 좁은 화면의 주문 한 건. 카드 어디를 눌러도 주문 상세(07)로 간다.
 * 번호 · 오른쪽 금액 → 상태 → 품목 → 날짜 순이고, 번호 · 금액 · 상태 자리는 견적 카드와 같다
 */
function OrderCard({ order }: { order: OrderSummary }) {
  const due = orderDue(order);
  const paymentDue = orderPaymentDue(order);
  return (
    <li
      className={cn(
        CARD,
        'relative transition-colors hover:bg-secondary',
        isEnded(order) && 'text-muted-foreground',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <OrderNoLink orderNo={order.orderNo} stretched />
        <p className="font-bold whitespace-nowrap">
          <span className="sr-only">금액 </span>
          <Money amount={order.chargeAmount} />
        </p>
      </div>
      {/* 상태는 번호 바로 아래 줄. 주문번호가 길어 옆에 두면 카드마다 줄바꿈이 달라진다. 입금 기한은 상태 옆 */}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <OrderProgressStatus
          status={order.status}
          paymentStatus={order.paymentStatus}
          className={STATUS_TEXT}
        />
        {paymentDue && (
          <PaymentDueText due={paymentDue} withVerb className="text-label" />
        )}
      </p>
      <p className="text-label">
        <span className="sr-only">품목 </span>
        <OrderItems order={order} />
      </p>
      <p className="text-label text-muted-foreground tabular-nums">
        {formatKstDate(order.createdAt)} 주문
        {due && ` · ${dueCardText(due)}`}
      </p>
      {hasAction(order) && (
        <div className="relative mt-1 flex">
          <OrderAction order={order} className="flex-1" />
        </div>
      )}
    </li>
  );
}

// 줄 하나를 그리지 못했을 때(응답 칸이 빠짐 등). 주문번호가 있으면 상세로 갈 수 있게 남긴다
const BROKEN_TEXT = '일부 정보를 불러오지 못했어요';

function BrokenOrderNo({ orderNo }: { orderNo: unknown }) {
  return typeof orderNo === 'string' && orderNo ? (
    <OrderNoLink orderNo={orderNo} />
  ) : (
    <span className="font-bold">주문</span>
  );
}

function BrokenOrderRow({ orderNo }: { orderNo: unknown }) {
  return (
    <tr className={ROW}>
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <BrokenOrderNo orderNo={orderNo} />
      </th>
      <td colSpan={6} className={cn(CELL, 'text-muted-foreground')}>
        {BROKEN_TEXT}
      </td>
    </tr>
  );
}

function BrokenOrderCard({ orderNo }: { orderNo: unknown }) {
  return (
    <li className={CARD}>
      <BrokenOrderNo orderNo={orderNo} />
      <p className="text-label text-muted-foreground">{BROKEN_TEXT}</p>
    </li>
  );
}

/**
 * 품목 `bracket_v3.stl 외 2건 · 17개`. 긴 파일 이름은 가운데를 줄이고 건수 · 수량은 늘 보인다 (docs/ui-rules.md 4.2).
 * stacked(데스크톱 표)는 파일 이름 아래 줄에 건수 · 수량을 두어 파일 이름이 칸 폭을 다 쓴다 (S15P31D110-351)
 */
function OrderItems({
  order,
  stacked = false,
}: {
  order: OrderSummary;
  stacked?: boolean;
}) {
  const { fileName, rest, detail } = orderItemsSummary(order);
  if (stacked && fileName) {
    return (
      <span className="grid min-w-0">
        <MiddleTruncate text={fileName} className="font-mono" />
        {detail && (
          <span className="text-label text-muted-foreground tabular-nums">
            {detail}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-baseline">
      {fileName && <MiddleTruncate text={fileName} className="font-mono" />}
      <span className="shrink-0 whitespace-pre tabular-nums">{rest}</span>
    </span>
  );
}

/**
 * 입금 대기 주문의 입금 기한. 표는 상태 칩 아래 `11월 13일까지`, 카드는 칩 옆 `11월 13일까지 입금`(withVerb).
 * 지나면 빨간 `입금 기한 지남`과 그 날짜 (표시만, 자동 취소 없음. docs/api.md 입금 기한, S15P31D110-351)
 */
function PaymentDueText({
  due,
  withVerb = false,
  className,
}: {
  due: PaymentDue;
  withVerb?: boolean;
  className?: string;
}) {
  if (due.overdue) {
    const text = `입금 기한 지남 · ${due.date}`;
    return (
      <span className={cn('font-semibold text-danger tabular-nums', className)}>
        {withVerb ? (
          text
        ) : (
          // 표 칸은 좁아 한 줄에 들도록 날짜를 앞에 짧게 쓴다
          <>
            <span aria-hidden="true">{due.date} 기한 지남</span>
            <span className="sr-only">{text}</span>
          </>
        )}
      </span>
    );
  }
  return (
    <span className={cn('text-muted-foreground tabular-nums', className)}>
      {withVerb ? (
        `${due.date}까지 입금`
      ) : (
        <>
          <span className="sr-only">입금 기한 </span>
          {due.date}까지
        </>
      )}
    </span>
  );
}

/** 표의 예상 납기 칸: 예상 납기 · `발송일 발송`, 취소 · 반려는 '—' */
function OrderDueText({ order }: { order: OrderSummary }) {
  const due = orderDue(order);
  if (!due) return <NoValue />;
  return due.kind === 'shipped' ? shippedText(due.date) : due.date;
}

// 카드에는 칸 이름이 없어 무슨 날인지 함께 쓴다
function dueCardText(due: OrderDue) {
  return due.kind === 'shipped'
    ? shippedText(due.date)
    : `예상 납기 ${due.date}`;
}

// 상태 칩 '발송 완료'와 같은 말
function shippedText(date: string) {
  return `${date} 발송`;
}

/** 주문번호 링크(07 주문 상세). stretched면 감싼 줄 · 카드 전체를 덮는다(안의 버튼은 그 위에 둔다) */
function OrderNoLink({
  orderNo,
  stretched = false,
}: {
  orderNo: string;
  stretched?: boolean;
}) {
  return (
    <Link
      href={orderDetailPath(orderNo)}
      className={cn(
        'font-mono font-bold whitespace-nowrap tabular-nums underline underline-offset-4 hover:text-primary',
        stretched && STRETCHED,
      )}
    >
      {orderNo}
    </Link>
  );
}
