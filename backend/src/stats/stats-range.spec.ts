import { ApiError } from '../common/api-error';
import {
  bucketStart,
  bucketStarts,
  kstToday,
  summaryRange,
  timeseriesRange,
} from './stats-range';

function expectRangeError(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const e = error as ApiError;
    expect([e.status, e.code]).toEqual([400, 'VALIDATION_FAILED']);
    expect(e.details).toEqual({
      fields: [expect.objectContaining({ path: 'from' })],
    });
    return;
  }
  throw new Error('400이 나와야 함');
}

describe('통계 기간 (docs/api.md 9장)', () => {
  it('오늘은 KST 날짜 (UTC 15시가 다음 날 0시)', () => {
    expect(kstToday(new Date('2026-10-31T15:00:00Z'))).toBe('2026-11-01');
    expect(kstToday(new Date('2026-10-31T14:59:59Z'))).toBe('2026-10-31');
  });

  it('구간 시작일: 주는 월요일, 월은 1일', () => {
    expect(bucketStart('2026-11-08', 'WEEK')).toBe('2026-11-02'); // 일요일
    expect(bucketStart('2026-11-02', 'WEEK')).toBe('2026-11-02'); // 월요일
    expect(bucketStart('2027-01-01', 'WEEK')).toBe('2026-12-28'); // 연도를 넘음
    expect(bucketStart('2026-11-30', 'MONTH')).toBe('2026-11-01');
    expect(bucketStart('2026-11-30', 'DAY')).toBe('2026-11-30');
  });

  it('구간 목록은 from이 속한 구간부터 to가 속한 구간까지 빠짐없이', () => {
    expect(
      bucketStarts({ from: '2026-02-27', to: '2026-03-01' }, 'DAY'),
    ).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
    expect(
      bucketStarts({ from: '2026-11-04', to: '2026-11-16' }, 'WEEK'),
    ).toEqual(['2026-11-02', '2026-11-09', '2026-11-16']);
    expect(
      bucketStarts({ from: '2025-11-15', to: '2026-02-01' }, 'MONTH'),
    ).toEqual(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01']);
  });

  it('요약 기본 기간은 to(기본 오늘)가 속한 달 1일부터, from > to면 400', () => {
    expect(summaryRange({}, '2026-11-03')).toEqual({
      from: '2026-11-01',
      to: '2026-11-03',
    });
    expect(summaryRange({ to: '2026-10-15' }, '2026-11-03')).toEqual({
      from: '2026-10-01',
      to: '2026-10-15',
    });
    expect(
      summaryRange({ from: '2026-11-03', to: '2026-11-03' }, '2026-11-03'),
    ).toEqual({ from: '2026-11-03', to: '2026-11-03' });
    expectRangeError(() =>
      summaryRange({ from: '2026-11-04', to: '2026-11-03' }, '2026-11-03'),
    );
    expectRangeError(() => summaryRange({ from: '2026-11-04' }, '2026-11-03'));
  });

  it('추이 기본 기간은 일 30개·주 12개·월 12개', () => {
    const today = '2026-11-03';
    const points = (granularity: 'DAY' | 'WEEK' | 'MONTH') =>
      bucketStarts(timeseriesRange({}, granularity, today), granularity);
    expect(timeseriesRange({}, 'DAY', today).from).toBe('2026-10-05');
    expect(points('DAY')).toHaveLength(30);
    expect(points('WEEK')).toHaveLength(12);
    expect(points('WEEK').at(-1)).toBe('2026-11-02');
    expect(timeseriesRange({}, 'MONTH', today).from).toBe('2025-12-01');
    expect(points('MONTH')).toHaveLength(12);
  });

  it('추이 구간은 366개까지, 넘으면 400', () => {
    const range = { from: '2025-01-01', to: '2026-01-01' }; // 366일
    expect(timeseriesRange(range, 'DAY', '2026-11-03')).toEqual(range);
    expectRangeError(() =>
      timeseriesRange({ ...range, to: '2026-01-02' }, 'DAY', '2026-11-03'),
    );
    expect(() =>
      timeseriesRange(
        { from: '2000-01-01', to: '2026-11-03' },
        'MONTH',
        '2026-11-03',
      ),
    ).not.toThrow(); // 323개월
    expectRangeError(() =>
      timeseriesRange({ from: '2026-11-04' }, 'WEEK', '2026-11-03'),
    );
  });
});
