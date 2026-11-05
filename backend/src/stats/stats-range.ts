import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';

/** 통계 기간 계산 (docs/api.md 9장). 날짜는 모두 KST 달력의 YYYY-MM-DD */
export type Granularity = 'DAY' | 'WEEK' | 'MONTH';
export type StatsRange = { from: string; to: string };
type RangeQuery = { from?: string | undefined; to?: string | undefined };

export const MAX_POINTS = 366;

// UTC 자정 Date로만 계산해 서버 시간대와 상관없게 한다
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const format = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

export const kstToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(now);

function shift(d: string, days: number, months = 0): string {
  const x = toDate(d);
  x.setUTCMonth(x.getUTCMonth() + months, x.getUTCDate() + days);
  return format(x);
}

/** 구간 시작일: 주는 월요일, 월은 1일 */
export function bucketStart(d: string, granularity: Granularity): string {
  const x = toDate(d);
  if (granularity === 'WEEK') return shift(d, -((x.getUTCDay() + 6) % 7));
  if (granularity === 'MONTH') return `${d.slice(0, 8)}01`;
  return d;
}

function bucketCount(range: StatsRange, granularity: Granularity): number {
  const from = toDate(bucketStart(range.from, granularity));
  const to = toDate(bucketStart(range.to, granularity));
  if (granularity === 'MONTH')
    return (
      (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
      to.getUTCMonth() -
      from.getUTCMonth() +
      1
    );
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  return (granularity === 'WEEK' ? days / 7 : days) + 1;
}

/** from이 속한 구간부터 to가 속한 구간까지의 시작일 (빈 구간도 0으로 채우려고) */
export function bucketStarts(
  range: StatsRange,
  granularity: Granularity,
): string[] {
  const start = bucketStart(range.from, granularity);
  return Array.from({ length: bucketCount(range, granularity) }, (_, i) => {
    if (granularity === 'MONTH') return shift(start, 0, i);
    return shift(start, granularity === 'WEEK' ? i * 7 : i);
  });
}

function invalidRange(reason: string): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '요청 형식이 올바르지 않습니다',
    { fields: [{ path: 'from', reason }] },
  );
}

function checked(range: StatsRange): StatsRange {
  if (range.from > range.to) throw invalidRange('to보다 늦을 수 없음');
  return range;
}

/** 요약: 기본은 to(기본 오늘)가 속한 달의 1일부터 */
export function summaryRange(query: RangeQuery, today: string): StatsRange {
  const to = query.to ?? today;
  return checked({ from: query.from ?? bucketStart(to, 'MONTH'), to });
}

/** 추이: 기본은 to까지 구간 30개(일)·12개(주·월). 구간이 MAX_POINTS를 넘으면 400 */
export function timeseriesRange(
  query: RangeQuery,
  granularity: Granularity,
  today: string,
): StatsRange {
  const to = query.to ?? today;
  const defaults: Record<Granularity, () => string> = {
    DAY: () => shift(to, -29),
    WEEK: () => shift(bucketStart(to, 'WEEK'), -77),
    MONTH: () => shift(bucketStart(to, 'MONTH'), 0, -11),
  };
  const range = checked({ from: query.from ?? defaults[granularity](), to });
  if (bucketCount(range, granularity) > MAX_POINTS)
    throw invalidRange(`구간이 ${MAX_POINTS}개를 넘음`);
  return range;
}
