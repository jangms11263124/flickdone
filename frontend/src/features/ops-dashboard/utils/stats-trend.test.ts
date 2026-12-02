import { describe, expect, it } from 'vitest';
import type { StatsTimeseries } from '../api/stats-api';
import { statsHref } from './stats-range';
import {
  DEFAULT_TREND,
  MAX_TREND_POINTS,
  formatAxisDate,
  formatAxisValue,
  formatPointDate,
  intervalCount,
  niceTicks,
  parseTrendOptions,
  resolveRange,
  tickIndexes,
  trendFigures,
  trendQuery,
  trendRangeError,
} from './stats-trend';

const params = (search: string) => new URLSearchParams(search);
const TODAY = '2026-11-09';

describe('주소의 추이 조건', () => {
  it('알 수 없는 값은 기본(접수 주문, 일)으로 되돌린다', () => {
    expect(parseTrendOptions(params(''))).toEqual(DEFAULT_TREND);
    expect(
      parseTrendOptions(params('metric=REVENUE&granularity=MONTH')),
    ).toEqual({ metric: 'REVENUE', granularity: 'MONTH' });
    expect(parseTrendOptions(params('metric=orders&granularity=YEAR'))).toEqual(
      DEFAULT_TREND,
    );
  });

  it('기본값이 아닌 지표 · 단위만 주소에 싣는다', () => {
    expect(statsHref({ from: '', to: '' }, DEFAULT_TREND)).toBe(
      '/backoffice/ops/dashboard',
    );
    expect(
      statsHref(
        { from: '2026-10-01', to: '' },
        { metric: 'REVENUE', granularity: 'DAY' },
      ),
    ).toBe('/backoffice/ops/dashboard?from=2026-10-01&metric=REVENUE');
    expect(
      statsHref(
        { from: '', to: '' },
        { metric: 'ORDERS', granularity: 'WEEK' },
      ),
    ).toBe('/backoffice/ops/dashboard?granularity=WEEK');
  });
});

describe('요약과 같은 기간', () => {
  it('정하지 않은 기간은 서버 규칙(종료일 오늘, 시작일 그 달 1일)으로 채운다', () => {
    expect(resolveRange({ from: '', to: '' }, TODAY)).toEqual({
      from: '2026-11-01',
      to: TODAY,
    });
    // 종료일만 정하면 시작일은 종료일이 속한 달 1일이다
    expect(resolveRange({ from: '', to: '2026-09-17' }, TODAY)).toEqual({
      from: '2026-09-01',
      to: '2026-09-17',
    });
    expect(resolveRange({ from: '2026-10-05', to: '' }, TODAY)).toEqual({
      from: '2026-10-05',
      to: TODAY,
    });
  });

  it('추이 요청은 채운 기간을 명시해 지표 · 단위와 함께 보낸다', () => {
    expect(
      trendQuery(
        { from: '', to: '' },
        { metric: 'REVENUE', granularity: 'WEEK' },
        TODAY,
      ),
    ).toEqual({
      metric: 'REVENUE',
      granularity: 'WEEK',
      from: '2026-11-01',
      to: TODAY,
    });
  });
});

describe('구간 수', () => {
  it('일: 양 끝을 포함해 센다', () => {
    expect(intervalCount('2026-11-01', '2026-11-01', 'DAY')).toBe(1);
    expect(intervalCount('2026-11-01', '2026-11-09', 'DAY')).toBe(9);
    // 윤년 2028년은 366일
    expect(intervalCount('2028-01-01', '2028-12-31', 'DAY')).toBe(366);
  });

  it('주: 월요일 시작이라 일요일과 월요일은 다른 주다', () => {
    // 2026-11-01은 일요일, 11-02는 월요일
    expect(intervalCount('2026-11-01', '2026-11-01', 'WEEK')).toBe(1);
    expect(intervalCount('2026-11-01', '2026-11-02', 'WEEK')).toBe(2);
    expect(intervalCount('2026-11-02', '2026-11-08', 'WEEK')).toBe(1);
    expect(intervalCount('2026-11-02', '2026-11-09', 'WEEK')).toBe(2);
  });

  it('월: 달 수를 센다', () => {
    expect(intervalCount('2026-11-05', '2026-11-20', 'MONTH')).toBe(1);
    expect(intervalCount('2026-10-31', '2026-11-01', 'MONTH')).toBe(2);
    expect(intervalCount('2025-12-01', '2026-02-01', 'MONTH')).toBe(3);
  });

  it('구간이 366개를 넘으면 단위를 키우라고 안내한다', () => {
    expect(MAX_TREND_POINTS).toBe(366);
    expect(
      trendRangeError({ from: '2028-01-01', to: '2028-12-31' }, 'DAY', TODAY),
    ).toBeUndefined();
    const error = trendRangeError(
      { from: '2026-01-01', to: '2027-01-02' },
      'DAY',
      '2027-01-02',
    );
    expect(error).toContain('일 단위');
    expect(error).toContain('367개');
    expect(
      trendRangeError({ from: '2026-01-01', to: '2027-01-02' }, 'WEEK', TODAY),
    ).toBeUndefined();
    // 기간을 정하지 않으면 이번 달이라 늘 짧다
    expect(trendRangeError({ from: '', to: '' }, 'DAY', TODAY)).toBeUndefined();
  });
});

describe('합계와 눈금', () => {
  const points: StatsTimeseries['points'] = [
    { start: '2026-11-01', value: 2 },
    { start: '2026-11-02', value: 0 },
    { start: '2026-11-03', value: 5 },
    { start: '2026-11-04', value: -1 },
  ];

  it('합계(요약과 같아야 하는 값), 최댓값과 그 구간을 구한다', () => {
    expect(trendFigures(points)).toEqual({
      total: 6,
      max: 5,
      min: -1,
      peakStart: '2026-11-03',
      allZero: false,
    });
    expect(trendFigures([{ start: '2026-11-01', value: 0 }])).toEqual({
      total: 0,
      max: 0,
      min: 0,
      peakStart: undefined,
      allZero: true,
    });
  });

  it('0을 포함하고 정수만 쓰는 눈금을 만든다', () => {
    expect(niceTicks(0, 7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
    expect(niceTicks(0, 540000)).toEqual([0, 200000, 400000, 600000]);
    // 음수 순매출은 0 아래까지 눈금을 둔다
    // 값이 모두 음수여도 0이 맨 위 눈금이다
    expect(niceTicks(-9, -3)).toEqual([-10, -5, 0]);
    expect(niceTicks(-5000, 8000)).toEqual([-5000, 0, 5000, 10000]);
  });

  it('세로축 문구: 건수는 숫자, 금액은 만 · 억으로 줄인다', () => {
    expect(formatAxisValue(0, 'REVENUE')).toBe('0');
    expect(formatAxisValue(5, 'ORDERS')).toBe('5');
    expect(formatAxisValue(9500, 'REVENUE')).toBe('9500');
    expect(formatAxisValue(520000, 'REVENUE')).toBe('52만');
    expect(formatAxisValue(125000, 'REVENUE')).toBe('12.5만');
    expect(formatAxisValue(120000000, 'REVENUE')).toBe('1.2억');
    expect(formatAxisValue(-50000, 'REVENUE')).toBe('-5만');
  });
});

describe('가로축', () => {
  it('날짜 문구: 일 · 주는 월/일, 해를 넘으면 연도, 월은 연월', () => {
    expect(formatAxisDate('2026-11-05', 'DAY', false)).toBe('11/05');
    expect(formatAxisDate('2026-11-05', 'WEEK', true)).toBe('26/11/05');
    expect(formatAxisDate('2026-11-01', 'MONTH', false)).toBe('2026-11');
  });

  it('구간 이름: 주는 시작일, 월은 연월', () => {
    expect(formatPointDate('2026-11-05', 'DAY')).toBe('2026-11-05');
    expect(formatPointDate('2026-11-02', 'WEEK')).toBe('2026-11-02 주');
    expect(formatPointDate('2026-11-01', 'MONTH')).toBe('2026년 11월');
  });

  it('글자를 둘 구간은 처음과 끝을 포함해 고르게 고른다', () => {
    expect(tickIndexes(0, 5)).toEqual([]);
    expect(tickIndexes(1, 5)).toEqual([0]);
    expect(tickIndexes(3, 6)).toEqual([0, 1, 2]);
    expect(tickIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(tickIndexes(10, 1)).toEqual([0]);
  });
});
