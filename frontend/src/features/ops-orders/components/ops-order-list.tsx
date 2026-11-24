'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { CARD } from '@/features/history/components/history-table';
import type {
  OrderListPage,
  OrderSummary,
} from '@/features/orders/api/order-list-api';
import { formatKstDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useOpsOrderList } from '../hooks/use-ops-order-list';
import {
  opsFilterError,
  opsOrderDetailHref,
  opsOrderQuery,
  opsOrdersHref,
  parseOpsOrderFilters,
  REFUND_PENDING_HREF,
  type OpsOrderFilters,
} from '../utils/ops-order-query';
import { OpsOrderFilterForm } from './ops-order-filters';

/**
 * 희망 납기 칸. 비워 두고 주문했으면 서버가 조회 때 계산한 예상 납기를 '(기본 납기)'로 보인다(저장하지 않음, 5차 QA).
 * 정렬 · '지난 희망 납기' 필터는 고객이 고른 날짜만 쓴다
 */
function dueText(
  order: Pick<OrderSummary, 'requestedDueDate' | 'expectedDueDate'>,
) {
  if (order.requestedDueDate) return order.requestedDueDate;
  return order.expectedDueDate
    ? `${order.expectedDueDate} (기본 납기)`
    : '미입력';
}

export function OpsOrderList() {
  const params = useSearchParams();
  const url = params.toString();
  const router = useRouter();
  const [seenUrl, setSeenUrl] = useState(url);
  // 내가 router로 보냈지만 아직 화면에 반영되지 않은 주소. 도착한 주소가 여기 있으면 입력 중인 값을 덮어쓰지 않는다
  const [sentUrls, setSentUrls] = useState<string[]>([]);
  // 뒤로 가기·바로가기처럼 밖에서 주소가 바뀐 횟수. 이때만 기다리던 주소 반영을 취소한다
  const [outsideCount, setOutsideCount] = useState(0);
  const [filters, setFilters] = useState(() => parseOpsOrderFilters(params));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  if (seenUrl !== url) {
    const mine = sentUrls.indexOf(url);
    setSeenUrl(url);
    if (mine >= 0) setSentUrls(sentUrls.slice(mine + 1));
    else {
      setSentUrls([]);
      setOutsideCount(outsideCount + 1);
      setFilters(parseOpsOrderFilters(params));
    }
  }
  const { state, reload, invalidate } = useOpsOrderList(filters);
  const error = opsFilterError(filters);

  useEffect(() => () => clearTimeout(timer.current), [outsideCount]);

  const go = (method: 'push' | 'replace', href: string) => {
    const sent = new URL(
      href,
      'https://orders.invalid',
    ).searchParams.toString();
    setSentUrls((urls) => (urls.includes(sent) ? urls : [...urls, sent]));
    router[method](href, { scroll: false });
  };

  const change = (values: Partial<OpsOrderFilters>, immediate = false) => {
    clearTimeout(timer.current);
    const next = { ...filters, ...values, page: 1 };
    // 환불을 고르면 일반 업무의 기본 상태·납기를 모두 해제한다.
    if (values.paymentStatus === 'REFUND_REQUESTED') {
      next.status = 'ALL';
      next.due = 'ALL';
    }
    if (
      JSON.stringify(opsOrderQuery(next)) !==
        JSON.stringify(opsOrderQuery(filters)) ||
      Boolean(opsFilterError(next)) !== Boolean(error)
    )
      invalidate();
    setFilters(next);
    if (opsFilterError(next)) return;
    const navigate = () => go('replace', opsOrdersHref(next));
    if (immediate) navigate();
    else timer.current = setTimeout(navigate, 300);
  };

  return (
    <>
      <PageHeader
        title="주문 관리"
        meta={
          state.status === 'ready' && !error
            ? `조회 결과 ${state.data.total}건`
            : undefined
        }
      />
      <div className="grid gap-6 p-4 md:p-8">
        <nav aria-label="주문 목록 바로가기" className="flex flex-wrap gap-2">
          <Link
            href="/backoffice/ops/orders"
            className={buttonVariants({ variant: 'secondary' })}
          >
            기본 업무
          </Link>
          <Link
            href="/backoffice/ops/orders?status=ALL&due=ALL"
            className={buttonVariants({ variant: 'secondary' })}
          >
            전체 이력
          </Link>
          <Link
            href={REFUND_PENDING_HREF}
            className={buttonVariants({ variant: 'secondary' })}
          >
            환불 대기
          </Link>
        </nav>
        <OpsOrderFilterForm
          filters={filters}
          error={error}
          onChange={change}
          onSubmit={() => {
            clearTimeout(timer.current);
            if (error) return;
            go('push', opsOrdersHref(filters));
            reload();
          }}
        />
        <output className="sr-only block">
          {!error && state.status === 'loading'
            ? '주문 목록을 불러오는 중이에요.'
            : ''}
        </output>
        {!error && state.status === 'loading' && (
          <p className="py-10 text-center text-muted-foreground">
            주문 목록을 불러오는 중이에요.
          </p>
        )}
        {!error && state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            <p>주문 목록을 불러오지 못했어요.</p>
            <Button onClick={reload}>다시 시도</Button>
          </div>
        )}
        {!error && state.status === 'ready' && (
          <OpsOrderResults data={state.data} filters={filters} />
        )}
      </div>
    </>
  );
}

function OpsOrderResults({
  data,
  filters,
}: Readonly<{
  data: OrderListPage;
  filters: OpsOrderFilters;
}>) {
  if (data.items.length === 0)
    return (
      <div className="grid justify-items-center gap-4 py-10">
        <p>
          {filters.page > 1 && data.total > 0
            ? '이 페이지에는 주문이 없어요.'
            : '조건에 맞는 주문이 없어요.'}
        </p>
        <Link href={opsOrdersHref(filters, 1)} className={buttonVariants()}>
          첫 페이지
        </Link>
        <Link
          href="/backoffice/ops/orders"
          className="text-label underline underline-offset-4"
        >
          조회 조건 초기화
        </Link>
      </div>
    );
  return (
    <>
      {/* 좁은 화면(md 미만)은 8칸 표 대신 카드로 쌓는다 (docs/ui-rules.md 7.4) */}
      <ul aria-label="운영자 주문 목록" className="grid gap-3 md:hidden">
        {data.items.map((order) => (
          <OpsOrderCard key={order.orderNo} order={order} filters={filters} />
        ))}
      </ul>
      {/* 표가 보이는 폭에서도 표(약 990px)가 더 넓으면 이 상자 안에서 옆으로 민다. 키보드로도 밀 수 있게 포커스를 받는다 */}
      <section
        tabIndex={0} // NOSONAR: 가로로 스크롤되는 표 상자는 키보드로도 포커스를 받아 밀 수 있어야 한다
        aria-label="운영자 주문 목록 표"
        className="overflow-x-auto rounded-card border border-border bg-card max-md:hidden"
      >
        <table
          aria-describedby="ops-order-table-note"
          className="w-full text-left text-label whitespace-nowrap"
        >
          <caption className="sr-only">운영자 주문 목록</caption>
          <thead className="border-b border-border bg-secondary text-muted-foreground">
            <tr>
              {[
                '주문번호',
                '주문 상태',
                '결제 상태',
                '청구 금액',
                '품목 수',
                '희망 납기',
                '재제작',
                '접수일',
              ].map((label) => (
                <th key={label} scope="col" className="px-3 py-3 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.items.map((order) => (
              <tr key={order.orderNo} className="hover:bg-secondary">
                <th scope="row" className="px-3 py-4 font-normal">
                  <Link
                    href={opsOrderDetailHref(order.orderNo, filters)}
                    className="font-mono font-bold underline underline-offset-4 hover:text-primary"
                  >
                    {order.orderNo}
                  </Link>
                </th>
                <td className="px-3 py-4">
                  <OrderStatusBadge status={order.status} audience="operator" />
                </td>
                <td className="px-3 py-4">
                  <PaymentStatusBadge
                    status={order.paymentStatus}
                    orderStatus={order.status}
                    audience="operator"
                  />
                  {order.paymentStatus === 'REFUND_REQUESTED' && (
                    <span className="mt-1 block text-caption text-warning">
                      환불 대기
                    </span>
                  )}
                </td>
                <td className="px-3 py-4 text-right">
                  <Money amount={order.chargeAmount} />
                </td>
                <td className="px-3 py-4 text-center tabular-nums">
                  {order.itemsCount}건
                </td>
                <td className="px-3 py-4 tabular-nums">{dueText(order)}</td>
                <td className="px-3 py-4 text-center tabular-nums">
                  {order.remakeCount}회
                </td>
                <td className="px-3 py-4 tabular-nums">
                  {formatKstDateTime(order.createdAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p
        id="ops-order-table-note"
        className="text-caption text-muted-foreground"
      >
        청구 금액은 VAT 포함, 접수일은 한국 시간이에요.
      </p>
      <Pagination
        page={filters.page}
        size={data.size}
        total={data.total}
        hrefFor={(page) => opsOrdersHref(filters, page)}
      />
    </>
  );
}

/** 좁은 화면의 주문 한 건. 표의 칸을 카드 한 장으로 줄이고, 카드 어디를 눌러도 주문 상세로 간다 */
function OpsOrderCard({
  order,
  filters,
}: Readonly<{
  order: OrderSummary;
  filters: OpsOrderFilters;
}>) {
  return (
    <li className={cn(CARD, 'relative transition-colors hover:bg-secondary')}>
      <div className="flex items-start justify-between gap-3">
        <Link
          href={opsOrderDetailHref(order.orderNo, filters)}
          className="font-mono font-bold underline underline-offset-4 after:absolute after:inset-0 after:rounded-card hover:text-primary"
        >
          {order.orderNo}
        </Link>
        <p className="font-bold whitespace-nowrap">
          <span className="sr-only">청구 금액 </span>
          <Money amount={order.chargeAmount} />
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <OrderStatusBadge status={order.status} audience="operator" />
        <PaymentStatusBadge
          status={order.paymentStatus}
          orderStatus={order.status}
          audience="operator"
        />
        {order.paymentStatus === 'REFUND_REQUESTED' && (
          <span className="text-caption text-warning">환불 대기</span>
        )}
      </div>
      <p className="text-label text-muted-foreground tabular-nums">
        품목 {order.itemsCount}건 · 재제작 {order.remakeCount}회
      </p>
      <p className="flex flex-wrap gap-x-3 text-label text-muted-foreground tabular-nums">
        <span>희망 납기 {dueText(order)}</span>
        <span>접수 {formatKstDateTime(order.createdAt)}</span>
      </p>
    </li>
  );
}
