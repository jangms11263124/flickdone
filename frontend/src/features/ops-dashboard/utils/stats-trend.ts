import type { StatsTimeseries, StatsTimeseriesQuery } from '../api/stats-api';
import type { StatsRange } from './stats-range';

export const TREND_METRICS = ['ORDERS', 'REVENUE'] as const;
export const TREND_GRANULARITIES = ['DAY', 'WEEK', 'MONTH'] as const;
export type TrendMetric = (typeof TREND_METRICS)[number];
export type TrendGranularity = (typeof TREND_GRANULARITIES)[number];

/** 추이 차트 조건. 기간은 요약과 같이 쓰고, 지표 · 단위만 따로 고른다 */
export type TrendOptions = {
  metric: TrendMetric;
  granularity: TrendGranularity;
};

export const DEFAULT_TREND: TrendOptions = {
  metric: 'ORDERS',
  granularity: 'DAY',
};

export const METRIC_LABEL: Record<TrendMetric, string> = {
  ORDERS: '접수 주문',
  REVENUE: '순매출',
};
export const GRANULARITY_LABEL: Record<TrendGranularity, string> = {
  DAY: '일',
  WEEK: '주',
  MONTH: '월',
};

/** 한 번에 그릴 수 있는 구간 수. 넘으면 서버가 400이다 (docs/api.md 9장) */
export const MAX_TREND_POINTS = 366;

function pick<T extends string>(
  value: string | null,
  values: readonly T[],
  fallback: T,
): T {
  return values.find((item) => item === value) ?? fallback;
}

/** 주소의 지표 · 단위. 알 수 없는 값은 기본(접수 주문, 일)으로 되돌린다 */
export function parseTrendOptions(
  params: Pick<URLSearchParams, 'get'>,
): TrendOptions {
  return {
    metric: pick(params.get('metric'), TREND_METRICS, DEFAULT_TREND.metric),
    granularity: pick(
      params.get('granularity'),
      TREND_GRANULARITIES,
      DEFAULT_TREND.granularity,
    ),
  };
}

const DAY_MS = 86_400_000;
const utcDay = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** 정하지 않은 기간을 서버와 같은 규칙으로 채운다: 종료일은 오늘, 시작일은 종료일이 속한 달 1일 */
export function resolveRange(range: StatsRange, today: string): StatsRange {
  const to = range.to || today;
  return { from: range.from || `${to.slice(0, 7)}-01`, to };
}

/** 그 기간을 그 단위로 나누면 몇 구간인가 (주는 월요일 시작, 월은 1일 시작) */
export function intervalCount(
  from: string,
  to: string,
  granularity: TrendGranularity,
): number {
  if (granularity === 'DAY') {
    return Math.round((utcDay(to) - utcDay(from)) / DAY_MS) + 1;
  }
  if (granularity === 'MONTH') {
    const months = (date: string) =>
      Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
    return months(to) - months(from) + 1;
  }
  // 월요일로 맞춘 날을 7일 단위로 센다
  const monday = (date: string) => {
    const time = utcDay(date);
    return time - ((new Date(time).getUTCDay() + 6) % 7) * DAY_MS;
  };
  return Math.round((monday(to) - monday(from)) / (7 * DAY_MS)) + 1;
}

/** 구간이 너무 많아 서버가 거절할 조건이면 그 이유 */
export function trendRangeError(
  range: StatsRange,
  granularity: TrendGranularity,
  today: string,
): string | undefined {
  const { from, to } = resolveRange(range, today);
  const count = intervalCount(from, to, granularity);
  if (count > MAX_TREND_POINTS)
    return `${GRANULARITY_LABEL[granularity]} 단위로는 구간 ${MAX_TREND_POINTS}개까지 볼 수 있어요. 지금 기간은 ${count}개예요. 단위를 키우거나 기간을 줄여주세요.`;
}

/** 요약과 같은 기간(정하지 않은 쪽은 서버 규칙으로 채워 명시)으로 추이를 요청한다 */
export function trendQuery(
  range: StatsRange,
  options: TrendOptions,
  today: string,
): StatsTimeseriesQuery {
  const { from, to } = resolveRange(range, today);
  return { metric: options.metric, granularity: options.granularity, from, to };
}

export type TrendFigures = {
  total: number;
  max: number;
  min: number;
  /** 가장 큰 값의 구간 시작일. 값이 모두 0이면 없다 */
  peakStart: string | undefined;
  allZero: boolean;
};

/** 합계(요약의 접수 건수 · 순매출과 같아야 한다)와 가장 큰 구간 */
export function trendFigures(points: StatsTimeseries['points']): TrendFigures {
  let total = 0;
  let max = 0;
  let min = 0;
  let peakStart: string | undefined;
  for (const point of points) {
    total += point.value;
    if (point.value > max) {
      max = point.value;
      peakStart = point.start;
    }
    if (point.value < min) min = point.value;
  }
  return {
    total,
    max,
    min,
    peakStart,
    allZero: points.every((p) => p.value === 0),
  };
}

/** 1~10으로 맞춘 눈금 간격을 1 · 2 · 5 · 10 중 크거나 같은 가장 작은 값으로 올린다 */
function stepBase(normalized: number) {
  if (normalized <= 1) return 1;
  if (normalized <= 2) return 2;
  if (normalized <= 5) return 5;
  return 10;
}

/** 0을 포함하는 깔끔한 눈금. 건수 · 원 모두 정수라 눈금도 정수만 쓴다 */
export function niceTicks(min: number, max: number, target = 4): number[] {
  const low = Math.min(0, min);
  // 값이 모두 0이어도 눈금이 두 개는 있어야 세로 길이가 0이 되지 않는다
  const high = low === 0 && max <= 0 ? 1 : Math.max(0, max);
  const span = high - low || 1;
  const raw = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = Math.max(1, Math.round(stepBase(normalized) * magnitude));
  const ticks: number[] = [];
  for (
    let value = Math.floor(low / step) * step;
    value <= Math.ceil(high / step) * step + step / 1000;
    value += step
  ) {
    ticks.push(Math.round(value * 1000) / 1000);
  }
  return ticks;
}

const trim = (value: number) => String(Math.round(value * 10) / 10);

/** 세로축 눈금 문구. 건수는 숫자, 금액은 만 · 억으로 줄인다 (단위는 차트 위에 따로 적는다) */
export function formatAxisValue(value: number, metric: TrendMetric): string {
  if (value === 0) return '0';
  if (metric === 'ORDERS') return String(value);
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 100_000_000) return `${sign}${trim(abs / 100_000_000)}억`;
  if (abs >= 10_000) return `${sign}${trim(abs / 10_000)}만`;
  return `${sign}${abs}`;
}

/** 가로축 눈금 문구. 기간이 해를 넘으면 연도를 붙인다 */
export function formatAxisDate(
  start: string,
  granularity: TrendGranularity,
  withYear: boolean,
): string {
  if (granularity === 'MONTH') return start.slice(0, 7);
  const monthDay = `${start.slice(5, 7)}/${start.slice(8, 10)}`;
  return withYear ? `${start.slice(2, 4)}/${monthDay}` : monthDay;
}

/** 구간 하나의 전체 이름 (말풍선 · 표). 주는 시작일, 월은 연월 */
export function formatPointDate(
  start: string,
  granularity: TrendGranularity,
): string {
  if (granularity === 'MONTH') {
    return `${start.slice(0, 4)}년 ${Number(start.slice(5, 7))}월`;
  }
  return granularity === 'WEEK' ? `${start} 주` : start;
}

/** 가로축에 글자를 둘 구간 번호. 처음과 끝을 포함해 고르게, 겹치지 않을 만큼만 */
export function tickIndexes(length: number, maxLabels: number): number[] {
  if (length <= 0) return [];
  if (length === 1 || maxLabels <= 1) return [0];
  const labels = Math.min(length, Math.max(2, maxLabels));
  const indexes = new Set<number>();
  for (let i = 0; i < labels; i += 1) {
    indexes.add(Math.round((i * (length - 1)) / (labels - 1)));
  }
  return [...indexes];
}
