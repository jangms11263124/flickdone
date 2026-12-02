'use client';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import type { StatsTimeseries } from '../api/stats-api';
import type { StatsQueryState } from '../hooks/use-stats-query';
import {
  GRANULARITY_LABEL,
  METRIC_LABEL,
  TREND_GRANULARITIES,
  TREND_METRICS,
  trendFigures,
  type TrendGranularity,
  type TrendMetric,
  type TrendOptions,
} from '../utils/stats-trend';
import { StatsLoadError } from './stats-load-error';
import { formatTrendValue, TrendChart } from './trend-chart';

const TREND_ERROR_COPY = {
  forbidden: '추이는 운영자와 관리자만 볼 수 있어요.',
  invalid: '조회 기간과 단위를 확인해주세요.',
  failed: '추이를 불러오지 못했어요.',
};

type Props = {
  options: TrendOptions;
  onOptionsChange: (options: TrendOptions) => void;
  state: StatsQueryState<StatsTimeseries>;
  /** 구간이 너무 많아 요청하지 않는 이유. 있으면 차트 대신 보인다 */
  rangeError: string | undefined;
  onRetry: () => void;
};

/**
 * 주문·매출 추이 (GET /admin/stats/timeseries). 기간은 위의 조회 기간을 요약과 같이 쓰고, 지표(접수 주문 · 순매출)와
 * 단위(일 · 주 · 월)는 고르면 바로 바뀐다. 합계는 요약의 접수 건수 · 순매출과 같다
 */
export function StatsTrend({
  options,
  onOptionsChange,
  state,
  rangeError,
  onRetry,
}: Readonly<Props>) {
  const loading = !rangeError && state.status === 'loading';
  return (
    <section aria-labelledby="stats-trend" className="grid gap-3">
      <div>
        <h2 id="stats-trend" className="text-section">
          추이
        </h2>
        <p className="text-label text-muted-foreground">
          위에서 고른 조회 기간을 구간으로 나눠 보여요.
        </p>
      </div>
      <div className="grid gap-4 rounded-card border border-border bg-card p-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="지표">
            <NativeSelect
              value={options.metric}
              onChange={(event) =>
                onOptionsChange({
                  ...options,
                  metric: event.target.value as TrendMetric,
                })
              }
            >
              {TREND_METRICS.map((metric) => (
                <NativeSelectOption key={metric} value={metric}>
                  {METRIC_LABEL[metric]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="단위">
            <NativeSelect
              value={options.granularity}
              onChange={(event) =>
                onOptionsChange({
                  ...options,
                  granularity: event.target.value as TrendGranularity,
                })
              }
            >
              {TREND_GRANULARITIES.map((granularity) => (
                <NativeSelectOption key={granularity} value={granularity}>
                  {GRANULARITY_LABEL[granularity]}별
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <output className="sr-only">
          {loading ? '추이를 불러오는 중이에요.' : ''}
        </output>
        {rangeError && (
          <p role="alert" className="text-label text-danger">
            {rangeError}
          </p>
        )}
        {loading && (
          <p className="py-10 text-center text-muted-foreground">
            추이를 불러오는 중이에요.
          </p>
        )}
        {!rangeError && state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            <StatsLoadError
              error={state}
              copy={TREND_ERROR_COPY}
              retry={
                <Button variant="soft" size="sm" onClick={onRetry}>
                  다시 시도
                </Button>
              }
            />
          </div>
        )}
        {!rangeError && state.status === 'ready' && (
          <TrendResult data={state.data} />
        )}
      </div>
    </section>
  );
}

function TrendResult({ data }: Readonly<{ data: StatsTimeseries }>) {
  const { total, allZero } = trendFigures(data.points);
  return (
    <div className="grid gap-3">
      <p className="text-label">
        <span className="text-muted-foreground">
          {data.from} ~ {data.to} · {GRANULARITY_LABEL[data.granularity]}별{' '}
          {METRIC_LABEL[data.metric]} 합계{' '}
        </span>
        <strong className="tabular-nums">
          {formatTrendValue(total, data.metric)}
        </strong>
      </p>
      {allZero && (
        <p className="text-label text-muted-foreground">
          {data.metric === 'ORDERS'
            ? '이 기간에는 접수된 주문이 없어요.'
            : '이 기간에는 매출이 없어요.'}
        </p>
      )}
      {data.points.length > 0 && <TrendChart data={data} />}
    </div>
  );
}
