'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/layout/page-header';
import { OrderStatusBadge } from '@/components/status/status-badge';
import { Money } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { formatCount } from '@/lib/format';
import { useStatsSummary } from '../hooks/use-stats-summary';
import { useStatsTimeseries } from '../hooks/use-stats-timeseries';
import type { StatsSummary } from '../api/stats-api';
import {
  DASHBOARD_STATUSES,
  hasNoOrders,
  isQuietPeriod,
  ordersOfStatusHref,
} from '../utils/stats-display';
import {
  parseStatsRange,
  statsHref,
  statsRangeError,
  todayKst,
} from '../utils/stats-range';
import {
  parseTrendOptions,
  trendQuery,
  trendRangeError,
  type TrendOptions,
} from '../utils/stats-trend';
import { StatsLoadError } from './stats-load-error';
import { StatsPeriodForm } from './stats-period-form';
import { StatsTrend } from './stats-trend';

const CARD = 'rounded-card border border-border bg-card p-4';

/**
 * 주문 현황판 (12, F4-05, GET /admin/stats/summary). 상태별 주문 수(지금 상태)와 기간의 접수 건수·매출(부가세 제외)을 보인다.
 * 기간은 주소(`?from=&to=`)에 두어 새로고침·뒤로 가기에도 유지된다. 운영자·관리자 모두 볼 수 있고
 * 접근 제어는 backoffice/(console)/layout.tsx의 RequireAuth가 맡는다. 아래에 주문·매출 추이 차트(83, GET /admin/stats/timeseries)가 이어진다. 지표·단위는 주소(`?metric=&granularity=`)에 둔다
 */
const SUMMARY_ERROR_COPY = {
  forbidden: '주문 현황은 운영자와 관리자만 볼 수 있어요.',
  invalid: '조회 기간을 확인해주세요.',
  failed: '주문 현황을 불러오지 못했어요.',
};

export function OpsDashboard() {
  const params = useSearchParams();
  const router = useRouter();
  const range = parseStatsRange(params);
  // 주소를 손으로 고쳐 서버가 거절할 기간이면 요청하지 않고 이유를 보인다
  const rangeError = statsRangeError(range);
  const { state, reload: reloadSummary } = useStatsSummary(range, !rangeError);
  // 추이는 요약과 같은 기간으로 그린다. 정하지 않은 쪽은 서버 규칙(이번 달 1일 ~ 오늘)으로 채워 명시한다
  const trend = parseTrendOptions(params);
  const today = todayKst();
  const trendError = rangeError
    ? undefined
    : trendRangeError(range, trend.granularity, today);
  const { state: trendState, reload: reloadTrend } = useStatsTimeseries(
    trendQuery(range, trend, today),
    !rangeError && !trendError,
  );
  const reload = () => {
    reloadSummary();
    reloadTrend();
  };
  const changeTrend = (next: TrendOptions) =>
    router.replace(statsHref(range, next), { scroll: false });

  return (
    <>
      <PageHeader
        title="주문 현황"
        meta={
          state.status === 'ready'
            ? `기간 ${state.data.from} ~ ${state.data.to}`
            : undefined
        }
      />
      <div className="grid gap-6 p-4 md:p-8">
        {/* 주소가 바뀌면(조회 · 뒤로 가기) 입력 칸을 그 기간으로 다시 맞춘다 */}
        <StatsPeriodForm
          key={`${range.from}~${range.to}`}
          range={range}
          onSubmit={(next) => {
            // 같은 기간이면 주소가 그대로라 다시 조회되지 않는다. 그 사이 주문·결제가 바뀌었을 수 있으므로 직접 다시 불러온다
            if (next.from === range.from && next.to === range.to) reload();
            else router.push(statsHref(next, trend), { scroll: false });
          }}
        />
        <output className="sr-only">
          {!rangeError && state.status === 'loading'
            ? '주문 현황을 불러오는 중이에요.'
            : ''}
        </output>
        {rangeError && (
          <p role="alert" className="py-10 text-center">
            {rangeError}
          </p>
        )}
        {!rangeError && state.status === 'loading' && (
          <p className="py-10 text-center text-muted-foreground">
            주문 현황을 불러오는 중이에요.
          </p>
        )}
        {!rangeError && state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            <StatsLoadError
              error={state}
              copy={SUMMARY_ERROR_COPY}
              retry={
                <Button variant="primary" onClick={reloadSummary}>
                  다시 시도
                </Button>
              }
            />
          </div>
        )}
        {!rangeError && state.status === 'ready' && (
          <Summary data={state.data} />
        )}
        {!rangeError && (
          <StatsTrend
            options={trend}
            onOptionsChange={changeTrend}
            state={trendState}
            rangeError={trendError}
            onRetry={reloadTrend}
          />
        )}
      </div>
    </>
  );
}

function Summary({ data }: Readonly<{ data: StatsSummary }>) {
  const { revenue } = data;
  return (
    <>
      <section aria-labelledby="stats-status" className="grid gap-3">
        <div>
          <h2 id="stats-status" className="text-section">
            상태별 주문
          </h2>
          <p className="text-label text-muted-foreground">
            지금 상태 기준이고 조회 기간과 상관없어요. 누르면 그 상태의 주문
            목록으로 가요.
          </p>
        </div>
        {hasNoOrders(data) && (
          <p className="text-label text-muted-foreground">
            아직 접수된 주문이 없어요.
          </p>
        )}
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {DASHBOARD_STATUSES.map((status) => (
            <li key={status}>
              <Link
                href={ordersOfStatusHref(status)}
                className={`${CARD} grid h-full content-between gap-3 transition-colors hover:bg-secondary`}
              >
                <OrderStatusBadge status={status} audience="operator" />
                <span className="text-page tabular-nums">
                  {formatCount(data.statusCounts[status])}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="stats-period" className="grid gap-3">
        <div>
          <h2 id="stats-period" className="text-section">
            기간 실적
          </h2>
          <p className="text-label text-muted-foreground">
            {data.from} ~ {data.to}
          </p>
        </div>
        {isQuietPeriod(data) && (
          <p className="text-label text-muted-foreground">
            이 기간에는 접수된 주문도 매출도 없어요.
          </p>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          <div className={`${CARD} grid content-between gap-3`}>
            <h3 className="text-label text-muted-foreground">접수된 주문</h3>
            <p className="text-page tabular-nums">
              {formatCount(data.orderCount)}
            </p>
            <p className="text-caption text-muted-foreground">
              취소·반려된 주문도 포함해요.
            </p>
          </div>
          <div className={`${CARD} grid content-between gap-3`}>
            <h3 className="text-label text-muted-foreground">
              순매출 (부가세 제외)
            </h3>
            <p className="text-page">
              <Money amount={revenue.netKrw} />
            </p>
            <dl className="grid gap-1 text-label">
              <Row
                label="주문 결제"
                value={<Money amount={revenue.orderKrw} />}
              />
              <Row
                label="재제작 추가 결제"
                value={<Money amount={revenue.remakeKrw} />}
              />
              <Row
                label="환불 완료"
                value={
                  revenue.refundKrw > 0 ? (
                    <span className="whitespace-nowrap tabular-nums">
                      −<Money amount={revenue.refundKrw} />
                    </span>
                  ) : (
                    <Money amount={0} />
                  )
                }
              />
            </dl>
          </div>
        </div>
        <ul className="grid list-disc gap-1 pl-5 text-caption text-muted-foreground">
          <li>
            매출은 부가세를 뺀 공급가예요. 결제 확인일·환불 완료일 기준이에요.
          </li>
          <li>
            재제작 추가 대금은 입금을 확인한 만큼 더하고, 환불은 완료된 주문만
            빼요. 환불을 요청만 한 주문은 아직 빼지 않아요.
          </li>
          <li>
            순매출은 주문 결제와 재제작 추가 결제를 더하고 환불 완료를 뺀
            값이에요.
          </li>
        </ul>
      </section>
    </>
  );
}

function Row({ label, value }: Readonly<{ label: string; value: ReactNode }>) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
