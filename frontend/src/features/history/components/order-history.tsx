'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { OrderProgressStatus } from '@/components/status/status-badge';
import {
  ORDER_STATUSES,
  orderStatusDisplay,
  paymentStatusDisplay,
} from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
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
  type OrderDue,
} from '../utils/order-summary';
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

// 고객이 할 일인 결제 대기를 맨 앞에. 결제 전에 취소 · 반려된 주문도 결제 전이라 함께 나온다 (docs/screens.md 5장 26번)
const STATUS_OPTIONS = [
  { value: UNPAID_FILTER, label: paymentStatusDisplay(UNPAID_FILTER).label },
  ...ORDER_STATUSES.map((status) => ({
    value: status,
    label: orderStatusDisplay(status).label,
  })),
];

/**
 * 08 주문 탭 (F3-06, GET /orders). 조건 · 페이지는 주소(?status=&paymentStatus=&from=&to=&q=&page=)에 두어 뒤로 가기 · 새로고침에도 남는다.
 * 줄마다 품목(첫 파일 이름 · 수량 합계)과 예상 납기(출고했으면 출고일)를 보인다.
 * 주문번호(휴대폰은 카드 전체)를 누르면 07 주문 상세로 간다. 고객이 목록에서 할 일이 없어 버튼은 두지 않는다
 * (재주문은 P1 API가 생기면 붙인다, docs/screens.md 5장 26번)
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

  return (
    <div className="grid gap-6 py-6 md:py-8">
      <HistoryHeader
        current="orders"
        filtered={filtered}
        listTotal={
          !filtered && state.status === 'ready' ? state.data.total : undefined
        }
      />
      <HistoryFilterForm
        key={formKey}
        label="주문 조회 조건"
        statusOptions={STATUS_OPTIONS}
        values={{
          status: filters.paymentStatus ?? filters.status,
          from: filters.from,
          to: filters.to,
          q: filters.q,
        }}
        withPeriodAndSearch
        onSearch={(values) =>
          router.push(historyHref('/orders', orderFiltersFromForm(values)))
        }
      />
      <OrderResults
        state={state}
        reload={reload}
        filters={filters}
        page={page}
      />
    </div>
  );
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
      <HistoryStatus message={state.status === 'loading' ? loadingLabel : ''} />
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
        resetHref="/orders"
        firstPageHref={historyHref('/orders', filters)}
      />
    );
  }
  return (
    <>
      <HistoryTable
        caption="주문 목록"
        minWidthClassName="min-w-5xl"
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
        {/* 칸 너비를 고정해 줄마다 간격이 같게 한다. 품목은 남은 칸.
            번호 · 상태 · 날짜 · 금액 순이고 품목은 금액 앞에 둔다(와이어프레임 08처럼 수량과 금액을 함께 읽는다).
            번호 · 품목은 왼쪽, 상태 · 날짜는 가운데, 금액은 오른쪽 (docs/screens.md 5장 26 · 98번) */}
        <colgroup>
          <col className="w-48" />
          <col className="w-40" />
          <col className="w-32" />
          <col className="w-40" />
          <col />
          <col className="w-40" />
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
              청구 금액
              <span className="block text-caption font-normal">VAT 포함</span>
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
      <Pagination
        page={page}
        size={size}
        total={total}
        hrefFor={(number) => historyHref('/orders', filters, number)}
      />
    </>
  );
}

// 끝난 주문(출고 · 취소)은 줄 전체를 흐리게 두어 진행 중인 주문이 먼저 보이게 한다 (견적 탭과 같다)
function isEnded(order: OrderSummary) {
  return orderStatusDisplay(order.status).tone === 'muted';
}

function OrderRow({ order }: { order: OrderSummary }) {
  return (
    <tr className={cn(ROW, isEnded(order) && 'text-muted-foreground')}>
      <th scope="row" className={cn(CELL, 'text-left font-normal')}>
        <OrderNoLink orderNo={order.orderNo} />
      </th>
      <td className={cn(CELL, 'text-center')}>
        <OrderProgressStatus
          status={order.status}
          paymentStatus={order.paymentStatus}
          className={STATUS_TEXT}
        />
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        {formatKstDate(order.createdAt)}
      </td>
      <td className={cn(CELL, 'text-center whitespace-nowrap tabular-nums')}>
        <OrderDueText order={order} />
      </td>
      <td className={CELL}>
        <OrderItems order={order} />
      </td>
      {/* 통화는 원화만 (정의서 9.2) */}
      <td className={cn(CELL, 'text-right')}>
        <Money amount={order.chargeAmount} />
      </td>
    </tr>
  );
}

/** 좁은 화면의 주문 한 건. 카드 어디를 눌러도 주문 상세(07)로 간다 */
function OrderCard({ order }: { order: OrderSummary }) {
  const due = orderDue(order);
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
        <p className="font-bold">
          <span className="sr-only">청구 금액 </span>
          <Money amount={order.chargeAmount} />
        </p>
      </div>
      <p className="text-label">
        <span className="sr-only">품목 </span>
        <OrderItems order={order} />
      </p>
      <p className="text-label text-muted-foreground tabular-nums">
        {formatKstDate(order.createdAt)} 주문
        {due && ` · ${dueCardText(due)}`}
      </p>
      <OrderProgressStatus
        status={order.status}
        paymentStatus={order.paymentStatus}
        className={STATUS_TEXT}
      />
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
      <td colSpan={5} className={cn(CELL, 'text-muted-foreground')}>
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

/** 품목 `bracket_v3.stl 외 2건 · 17개`. 긴 파일 이름은 가운데를 줄이고 건수 · 수량은 늘 보인다 (docs/ui-rules.md 4.2) */
function OrderItems({ order }: { order: OrderSummary }) {
  const { fileName, rest } = orderItemsSummary(order);
  return (
    <span className="flex min-w-0 items-baseline">
      {fileName && <MiddleTruncate text={fileName} className="font-mono" />}
      <span className="shrink-0 whitespace-pre tabular-nums">{rest}</span>
    </span>
  );
}

/** 표의 예상 납기 칸: 예상 납기 · `출고일 출고`, 취소 · 반려는 '—' */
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

function shippedText(date: string) {
  return `${date} 출고`;
}

/** 주문번호 링크(07 주문 상세). stretched면 감싼 카드 전체를 덮는다 */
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
        stretched && 'after:absolute after:inset-0 after:rounded-card',
      )}
    >
      {orderNo}
    </Link>
  );
}
