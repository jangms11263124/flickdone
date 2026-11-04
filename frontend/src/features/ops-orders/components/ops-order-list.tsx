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
import type { OrderListPage } from '@/features/orders/api/order-list-api';
import { formatKstDateTime } from '@/lib/format';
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
            href="/ops/orders"
            className={buttonVariants({ variant: 'secondary' })}
          >
            기본 업무
          </Link>
          <Link
            href="/ops/orders?status=ALL&due=ALL"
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
        <p role="status" className="sr-only">
          {!error && state.status === 'loading'
            ? '주문 목록을 불러오는 중이에요.'
            : ''}
        </p>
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
}: {
  data: OrderListPage;
  filters: OpsOrderFilters;
}) {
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
          href="/ops/orders"
          className="text-label underline underline-offset-4"
        >
          조회 조건 초기화
        </Link>
      </div>
    );
  return (
    <>
      <div className="overflow-x-auto rounded-card border border-border bg-card">
        <table className="w-full text-left text-label whitespace-nowrap">
          <caption className="sr-only">운영자 주문 목록</caption>
          <thead className="border-b border-border bg-secondary text-muted-foreground">
            <tr>
              {[
                '주문번호',
                '주문 상태',
                '결제 상태',
                '청구 금액 (VAT 포함)',
                '품목 수',
                '희망 납기',
                '재제작',
                '접수일 (한국 시간)',
                '상세',
              ].map((label) => (
                <th key={label} scope="col" className="px-4 py-3 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.items.map((order) => (
              <tr key={order.orderNo} className="hover:bg-secondary">
                <th scope="row" className="px-4 py-4 font-normal">
                  <Link
                    href={opsOrderDetailHref(order.orderNo, filters)}
                    className="font-mono font-bold underline underline-offset-4 hover:text-primary"
                  >
                    {order.orderNo}
                  </Link>
                </th>
                <td className="px-4 py-4">
                  <OrderStatusBadge status={order.status} audience="operator" />
                </td>
                <td className="px-4 py-4">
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
                <td className="px-4 py-4 text-right">
                  <Money amount={order.chargeAmount} />
                </td>
                <td className="px-4 py-4 text-center tabular-nums">
                  {order.itemsCount}건
                </td>
                <td className="px-4 py-4 tabular-nums">
                  {order.requestedDueDate ?? '미입력'}
                </td>
                <td className="px-4 py-4 text-center tabular-nums">
                  {order.remakeCount}회
                </td>
                <td className="px-4 py-4 tabular-nums">
                  {formatKstDateTime(order.createdAt)}
                </td>
                <td className="px-4 py-4">
                  <Link
                    href={opsOrderDetailHref(order.orderNo, filters)}
                    aria-label={`${order.orderNo} 상세`}
                    className="underline underline-offset-4 hover:text-primary"
                  >
                    상세
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination
        page={filters.page}
        size={data.size}
        total={data.total}
        hrefFor={(page) => opsOrdersHref(filters, page)}
      />
    </>
  );
}
