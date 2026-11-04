import { describe, expect, it } from 'vitest';
import { formatWaitTime } from './review-wait-time';

const CREATED = '2026-11-02T00:00:00Z';
const at = (minutes: number) => Date.parse(CREATED) + minutes * 60_000;

describe('검토 대기 시간', () => {
  it('분·시간·일 단위로 지난 시간을 보인다', () => {
    expect(formatWaitTime(CREATED, at(0) + 59_000)).toBe('1분 미만');
    expect(formatWaitTime(CREATED, at(1))).toBe('1분');
    expect(formatWaitTime(CREATED, at(59))).toBe('59분');
    expect(formatWaitTime(CREATED, at(60))).toBe('1시간');
    expect(formatWaitTime(CREATED, at(200))).toBe('3시간 20분');
    expect(formatWaitTime(CREATED, at(24 * 60))).toBe('1일');
    expect(formatWaitTime(CREATED, at(2 * 24 * 60 + 4 * 60 + 30))).toBe(
      '2일 4시간',
    );
  });

  it('접수 시각보다 이른 시계는 1분 미만으로 두고 읽을 수 없는 일시는 null이다', () => {
    expect(formatWaitTime(CREATED, at(-30))).toBe('1분 미만');
    expect(formatWaitTime('not-a-date', at(5))).toBeNull();
  });
});
