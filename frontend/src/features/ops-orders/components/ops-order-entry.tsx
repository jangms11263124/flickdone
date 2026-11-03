'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import {
  OrderStatusBadge,
  PaymentStatusBadge,
} from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { apiRequest, isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import type { ApiResponse } from '@/shared/types/api';
import { opsOrderReturnHref } from '../utils/ops-order-query';

type Summary = Pick<
  Extract<ApiResponse<'/orders/{orderNo}', 'get'>, { chargeAmount: number }>,
  | 'orderNo'
  | 'status'
  | 'paymentStatus'
  | 'chargeAmount'
  | 'itemsCount'
  | 'requestedDueDate'
  | 'remakeCount'
  | 'createdAt'
>;
type EntryState = { orderNo: string } & (
  { status: 'ready'; data: Summary } | { status: 'missing' | 'error' }
);

/** 53의 상세 진입점. 조회 요약과 목록 복귀만 제공하며 상태 변경은 별도 작업이다. */
export function OpsOrderEntry() {
  const { orderNo } = useParams<{ orderNo: string }>();
  const params = useSearchParams();
  const returnHref = opsOrderReturnHref(params.get('returnTo'));
  const [result, setResult] = useState<EntryState>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiRequest<Summary>(`/orders/${encodeURIComponent(orderNo)}`, {
      signal: controller.signal,
    }).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ orderNo, status: 'ready', data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            orderNo,
            status:
              isApiError(error) && error.status === 404 ? 'missing' : 'error',
          });
      },
    );
    return () => controller.abort();
  }, [orderNo, attempt]);
  const state = result?.orderNo === orderNo ? result : undefined;
  return (
    <>
      <PageHeader title="주문 상세" />
      <div className="grid gap-6 p-4 md:p-8">
        <Link
          href={returnHref}
          className="w-fit text-label underline underline-offset-4"
        >
          주문 목록으로
        </Link>
        <h2 className="font-mono text-section font-bold">{orderNo}</h2>
        {!state && <p role="status">주문을 불러오는 중입니다.</p>}
        {state?.status === 'missing' && (
          <p role="alert">주문을 찾을 수 없습니다.</p>
        )}
        {state?.status === 'error' && (
          <div role="alert" className="grid justify-items-start gap-4">
            <p>주문을 불러오지 못했습니다.</p>
            <Button
              onClick={() => {
                setResult(undefined);
                setAttempt((value) => value + 1);
              }}
            >
              다시 시도
            </Button>
          </div>
        )}
        {state?.status === 'ready' && (
          <section
            aria-label="주문 요약"
            className="grid gap-6 rounded-card border border-border bg-card p-6"
          >
            <div className="flex flex-wrap gap-3">
              <OrderStatusBadge
                status={state.data.status}
                audience="operator"
              />
              <PaymentStatusBadge
                status={state.data.paymentStatus}
                orderStatus={state.data.status}
                audience="operator"
              />
            </div>
            <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <div>
                <dt className="text-label text-muted-foreground">
                  청구 금액 (VAT 포함)
                </dt>
                <dd>
                  <Money amount={state.data.chargeAmount} />
                </dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">품목 수</dt>
                <dd>{state.data.itemsCount}건</dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">희망 납기</dt>
                <dd>{state.data.requestedDueDate ?? '미입력'}</dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">재제작</dt>
                <dd>{state.data.remakeCount}회</dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">
                  접수일 (한국 시간)
                </dt>
                <dd>{formatKstDateTime(state.data.createdAt)}</dd>
              </div>
            </dl>
          </section>
        )}
      </div>
    </>
  );
}
