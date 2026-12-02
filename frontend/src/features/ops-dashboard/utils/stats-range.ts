import type { StatsSummaryQuery } from '../api/stats-api';
import { DEFAULT_TREND, type TrendOptions } from './stats-trend';

export const DASHBOARD_PATH = '/backoffice/ops/dashboard';
/** API가 받는 가장 이른 날짜 (docs/api.md 9장 통계) */
export const STATS_MIN_DATE = '2000-01-01';

/** 조회 기간. 빈 값은 "정하지 않음"이고 서버가 이번 달 1일 ~ 오늘로 채운다 */
export type StatsRange = { from: string; to: string };

/** 실제 있는 달력 날짜 'YYYY-MM-DD'인지 (2월 30일 · 0000년 같은 값은 아니다) */
function dateText(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

/** 주소의 기간. 날짜 꼴이 아닌 값은 "정하지 않음"으로 되돌린다 */
export function parseStatsRange(
  params: Pick<URLSearchParams, 'get'>,
): StatsRange {
  const read = (key: string) => {
    const value = params.get(key) ?? '';
    return dateText(value) ? value : '';
  };
  return { from: read('from'), to: read('to') };
}

const KST_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 한국 시간 기준 오늘 'YYYY-MM-DD' */
export function todayKst(now: Date = new Date()): string {
  return KST_DAY.format(now);
}

/**
 * 서버가 400으로 거절할 기간이면 그 이유. 종료일을 비우면 서버는 오늘로 채우므로 시작일이 오늘보다 늦어도 거절된다.
 * 같은 규칙을 요청 전에 보여 줘 쓸데없는 요청과 "조회하지 못했어요"를 피한다
 */
export function statsRangeError(
  range: StatsRange,
  today: string = todayKst(),
): string | undefined {
  const { from, to } = range;
  if ([from, to].some((value) => value && !dateText(value)))
    return '기간을 올바른 날짜로 입력해주세요.';
  if ([from, to].some((value) => value && value < STATS_MIN_DATE))
    return '2000년 1월 1일 이후 날짜로 입력해주세요.';
  if (from && to && from > to) return '종료일은 시작일 이후로 골라주세요.';
  if (from && !to && from > today)
    return '시작일이 오늘보다 늦어요. 종료일을 함께 골라주세요.';
}

export function statsQuery(range: StatsRange): StatsSummaryQuery {
  return { from: range.from || undefined, to: range.to || undefined };
}

/**
 * 그 기간(과 추이 조건)의 주소. 정하지 않았거나 기본값이면 쓰지 않아 기본이면 쿼리 없이 `/backoffice/ops/dashboard`
 */
export function statsHref(
  range: StatsRange,
  trend: TrendOptions = DEFAULT_TREND,
): string {
  const params = new URLSearchParams();
  if (range.from) params.set('from', range.from);
  if (range.to) params.set('to', range.to);
  if (trend.metric !== DEFAULT_TREND.metric) params.set('metric', trend.metric);
  if (trend.granularity !== DEFAULT_TREND.granularity)
    params.set('granularity', trend.granularity);
  const search = params.toString();
  return search ? `${DASHBOARD_PATH}?${search}` : DASHBOARD_PATH;
}
