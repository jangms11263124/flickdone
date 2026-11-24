import { ORDER_STATUSES } from '@/components/status/status-display';
import type { OrderListQuery } from '@/features/orders/api/order-list-api';

export const OPS_PAGE_SIZE = 20;
export const PAYMENT_STATUSES = [
  'UNPAID',
  'PAID',
  'REFUND_REQUESTED',
  'REFUNDED',
] as const;
export const DUE_FILTERS = [
  'UPCOMING',
  'OVERDUE',
  'UNSPECIFIED',
  'ALL',
] as const;

export type OpsOrderFilters = {
  status: NonNullable<OrderListQuery['status']> | '';
  paymentStatus: NonNullable<OrderListQuery['paymentStatus']> | '';
  due: NonNullable<OrderListQuery['due']>;
  from: string;
  to: string;
  q: string;
  email: string;
  page: number;
};

function pick<T extends string>(
  value: string | null,
  values: readonly T[],
  fallback: T,
): T {
  return values.find((item) => item === value) ?? fallback;
}

function dateText(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !value.startsWith('0000') &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export function parseOpsOrderFilters(
  params: Pick<URLSearchParams, 'get'>,
): OpsOrderFilters {
  const page = params.get('page') ?? '';
  return {
    status: pick(params.get('status'), ['', 'ALL', ...ORDER_STATUSES], ''),
    paymentStatus: pick(
      params.get('paymentStatus'),
      ['', ...PAYMENT_STATUSES],
      '',
    ),
    due: pick(params.get('due'), DUE_FILTERS, 'UPCOMING'),
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    q: params.get('q') ?? '',
    email: params.get('email') ?? '',
    page: /^\d{1,6}$/.test(page) ? Math.max(1, Number(page)) : 1,
  };
}

export function opsFilterError(filters: OpsOrderFilters): string | undefined {
  const email = filters.email.trim();
  if (email.length > 255 || /\s/.test(email))
    return '이메일 검색어는 공백 없이 255자 이내로 입력해주세요.';
  if (filters.q.trim().length > 128)
    return '주문·품목 번호는 128자 이내로 입력해주세요.';
  if ([filters.from, filters.to].some((value) => value && !dateText(value)))
    return '주문일을 올바른 날짜로 입력해주세요.';
  if (filters.from && filters.to && filters.from > filters.to)
    return '기간 종료는 시작일 이후로 골라주세요.';
}

export function opsOrderQuery(filters: OpsOrderFilters): OrderListQuery {
  return {
    status: filters.status || undefined,
    paymentStatus: filters.paymentStatus || undefined,
    due: filters.due,
    from: filters.from || undefined,
    to: filters.to || undefined,
    q: filters.q.trim() || undefined,
    email: filters.email.trim().toLowerCase() || undefined,
    page: filters.page,
    size: OPS_PAGE_SIZE,
  };
}

export function opsOrdersHref(
  filters: OpsOrderFilters,
  page = filters.page,
): string {
  const params = new URLSearchParams();
  const query = opsOrderQuery({ ...filters, page });
  for (const [key, value] of Object.entries(query)) {
    if (
      value === undefined ||
      key === 'size' ||
      (key === 'page' && value === 1)
    )
      continue;
    if (key === 'due' && value === 'UPCOMING') continue;
    params.set(key, String(value));
  }
  const search = params.toString();
  const suffix = search ? `?${search}` : '';
  return `/backoffice/ops/orders${suffix}`;
}

export const REFUND_PENDING_HREF =
  '/backoffice/ops/orders?status=ALL&paymentStatus=REFUND_REQUESTED&due=ALL';

export function opsOrderDetailHref(
  orderNo: string,
  filters: OpsOrderFilters,
): string {
  return `/backoffice/ops/orders/${encodeURIComponent(orderNo)}?returnTo=${encodeURIComponent(opsOrdersHref(filters))}`;
}

export function opsOrderReturnHref(value: string | null): string {
  if (!value) return '/backoffice/ops/orders';
  try {
    const url = new URL(value, 'https://orders.invalid');
    return url.origin === 'https://orders.invalid' &&
      url.pathname === '/backoffice/ops/orders'
      ? opsOrdersHref(parseOpsOrderFilters(url.searchParams))
      : '/backoffice/ops/orders';
  } catch {
    return '/backoffice/ops/orders';
  }
}
