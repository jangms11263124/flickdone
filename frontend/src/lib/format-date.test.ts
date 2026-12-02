import { describe, expect, it } from 'vitest';
import {
  formatBusinessDays,
  formatDate,
  formatKstDeadline,
  formatKstShortDateTime,
} from './format-date';

describe('formatDate', () => {
  it('날짜는 월 · 일 · 요일로 쓴다', () => {
    expect(formatDate('2026-11-12')).toBe('11월 12일 (목)');
    expect(formatDate('2026-11-01')).toBe('11월 1일 (일)');
    expect(formatDate('2027-01-05')).toBe('1월 5일 (화)');
  });

  it('날짜 꼴이 아니거나 없는 날이면 받은 값 그대로', () => {
    expect(formatDate('2026-02-30')).toBe('2026-02-30');
    expect(formatDate('내일')).toBe('내일');
  });
});

describe('formatBusinessDays', () => {
  it('영업일 수에 단위를 붙인다', () => {
    expect(formatBusinessDays(6)).toBe('6영업일');
  });
});

describe('한국 시간 일시', () => {
  it('진행 기록 시각은 월 · 일 · 시:분', () => {
    expect(formatKstShortDateTime('2026-11-02T03:10:00Z')).toBe(
      '11월 2일 12:10',
    );
    // 한국 시간으로 날이 바뀐다
    expect(formatKstShortDateTime('2026-11-02T15:05:00Z')).toBe(
      '11월 3일 00:05',
    );
  });

  it('마감은 요일까지 쓴다', () => {
    expect(formatKstDeadline('2026-11-23T00:00:00Z')).toBe(
      '11월 23일 (월) 09:00',
    );
  });

  it('읽을 수 없는 일시는 받은 값 그대로', () => {
    expect(formatKstShortDateTime('soon')).toBe('soon');
    expect(formatKstDeadline('soon')).toBe('soon');
  });
});
