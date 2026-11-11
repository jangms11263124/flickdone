import {
  ORDER_STATUSES,
  QUOTE_STATUSES,
  type OrderStatus,
  type QuoteStatus,
} from '@/components/status/status-display';

/** 08 목록 한 페이지의 줄 수 (API 기본 20) */
export const HISTORY_PAGE_SIZE = 20;
/** 주문 검색어 최대 길이 (GET /orders의 q) */
export const ORDER_SEARCH_MAX_LENGTH = 128;

/** 주문 탭 상태 칸의 '입금 대기'. 주문 상태가 아니라 결제 상태로 거른다 (GET /orders의 paymentStatus) */
export const UNPAID_FILTER = 'UNPAID';

/** 주문 탭 조건 (GET /orders의 status · paymentStatus · from · to · q). 기간은 주문일(한국 날짜) 'YYYY-MM-DD' */
export type OrderFilters = {
  status?: OrderStatus;
  paymentStatus?: typeof UNPAID_FILTER;
  from?: string;
  to?: string;
  q?: string;
};

/** 견적 탭 조건 (GET /quotes는 상태 하나만 고른다) */
export type QuoteFilters = { status?: QuoteStatus };

type SearchParams = Pick<URLSearchParams, 'get'>;

/** 주소의 page. 1 이상 정수가 아니면 1 */
export function parsePage(params: SearchParams): number {
  const raw = params.get('page') ?? '';
  if (!/^\d{1,6}$/.test(raw)) return 1;
  return Math.max(1, Number(raw));
}

function pick<T extends string>(
  value: string | null,
  allowed: readonly T[],
): T | undefined {
  return allowed.find((item) => item === value);
}

/** 'YYYY-MM-DD'이고 달력에 있는 날짜인지 */
export function isDateText(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

// 값이 있는 조건만 남긴다. 주소 · 요청 · 비교가 같은 모양이 되게
function compact<T extends Record<string, string | undefined>>(filters: T): T {
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value),
  ) as T;
}

/**
 * 주소(?status=&paymentStatus=&from=&to=&q=)의 주문 조건. 모르는 상태 · 날짜가 아닌 값은 버리고, 시작일이 종료일보다 늦으면 기간을 뺀다.
 * 상태 칸은 하나라 주문 상태와 결제 대기가 함께 오면 주문 상태만 둔다.
 * 손으로 고친 주소로 서버가 400을 돌려주지 않게 화면에서 거른다
 */
export function parseOrderFilters(params: SearchParams): OrderFilters {
  const date = (key: string) => {
    const value = params.get(key);
    return value && isDateText(value) ? value : undefined;
  };
  let from = date('from');
  let to = date('to');
  if (from && to && from > to) {
    from = undefined;
    to = undefined;
  }
  const status = pick(params.get('status'), ORDER_STATUSES);
  return compact({
    status,
    paymentStatus: status
      ? undefined
      : pick(params.get('paymentStatus'), [UNPAID_FILTER]),
    from,
    to,
    q: params.get('q')?.trim().slice(0, ORDER_SEARCH_MAX_LENGTH).trim(),
  });
}

/**
 * 주문 조회 폼의 값을 조건으로. 상태 칸에서 결제 대기를 고르면 paymentStatus로 보낸다
 */
export function orderFiltersFromForm({
  status,
  ...rest
}: Record<'status' | 'from' | 'to' | 'q', string>): OrderFilters {
  const params = new URLSearchParams(rest);
  params.set(status === UNPAID_FILTER ? 'paymentStatus' : 'status', status);
  return parseOrderFilters(params);
}

/** 주소(?status=)의 견적 조건 */
export function parseQuoteFilters(params: SearchParams): QuoteFilters {
  return compact({ status: pick(params.get('status'), QUOTE_STATUSES) });
}

export function hasFilters(filters: OrderFilters | QuoteFilters): boolean {
  return Object.values(filters).some(Boolean);
}

/** 08 목록 주소. 조건은 값이 있는 것만, page는 2쪽부터 붙인다 */
export function historyHref(
  path: '/orders' | '/quotes',
  filters: OrderFilters | QuoteFilters,
  page = 1,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** 07 주문 상세 주소 */
export function orderDetailPath(orderNo: string) {
  return `/orders/${encodeURIComponent(orderNo)}`;
}
