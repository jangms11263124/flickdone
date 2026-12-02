import { describe, expect, it } from 'vitest';
import {
  parseStatsRange,
  statsHref,
  statsQuery,
  statsRangeError,
  todayKst,
} from './stats-range';

const params = (search: string) => new URLSearchParams(search);

describe('주소의 조회 기간', () => {
  it('날짜 꼴이 아닌 값은 정하지 않음으로 되돌린다', () => {
    expect(parseStatsRange(params(''))).toEqual({ from: '', to: '' });
    expect(parseStatsRange(params('from=2026-11-01&to=2026-11-09'))).toEqual({
      from: '2026-11-01',
      to: '2026-11-09',
    });
    expect(parseStatsRange(params('from=2026-02-30&to=abc'))).toEqual({
      from: '',
      to: '',
    });
  });

  it('정한 기간만 요청과 주소에 싣는다', () => {
    expect(statsQuery({ from: '', to: '' })).toEqual({
      from: undefined,
      to: undefined,
    });
    expect(statsQuery({ from: '2026-11-01', to: '' })).toEqual({
      from: '2026-11-01',
      to: undefined,
    });
    expect(statsHref({ from: '', to: '' })).toBe('/backoffice/ops/dashboard');
    expect(statsHref({ from: '2026-11-01', to: '2026-11-09' })).toBe(
      '/backoffice/ops/dashboard?from=2026-11-01&to=2026-11-09',
    );
    expect(statsHref({ from: '', to: '2026-11-09' })).toBe(
      '/backoffice/ops/dashboard?to=2026-11-09',
    );
  });
});

describe('한국 시간 오늘', () => {
  it('UTC 날짜가 달라도 한국 날짜로 센다', () => {
    // UTC 11-08 16:00 = KST 11-09 01:00
    expect(todayKst(new Date('2026-11-08T16:00:00Z'))).toBe('2026-11-09');
    expect(todayKst(new Date('2026-11-08T14:59:00Z'))).toBe('2026-11-08');
  });
});

describe('서버가 거절할 기간', () => {
  const today = '2026-11-09';

  it('비어 있거나 올바른 기간이면 막지 않는다', () => {
    expect(statsRangeError({ from: '', to: '' }, today)).toBeUndefined();
    expect(
      statsRangeError({ from: '2026-11-01', to: '2026-11-09' }, today),
    ).toBeUndefined();
    expect(
      statsRangeError({ from: '2026-11-09', to: '' }, today),
    ).toBeUndefined();
    expect(
      statsRangeError({ from: '', to: '2026-10-31' }, today),
    ).toBeUndefined();
    // 같은 날은 하루 기간이다
    expect(
      statsRangeError({ from: '2026-11-05', to: '2026-11-05' }, today),
    ).toBeUndefined();
  });

  it('시작일이 종료일보다 늦으면 막는다', () => {
    expect(
      statsRangeError({ from: '2026-11-09', to: '2026-11-01' }, today),
    ).toContain('시작일 이후');
  });

  it('종료일을 비우면 오늘이 종료일이라, 시작일이 오늘보다 늦으면 막는다', () => {
    expect(statsRangeError({ from: '2026-11-10', to: '' }, today)).toContain(
      '오늘보다',
    );
  });

  it('2000년 이전 날짜와 없는 날짜는 막는다', () => {
    expect(statsRangeError({ from: '1999-12-31', to: '' }, today)).toContain(
      '2000년',
    );
    expect(statsRangeError({ from: '2026-02-30', to: '' }, today)).toContain(
      '올바른 날짜',
    );
  });
});
