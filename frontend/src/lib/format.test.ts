import { describe, expect, it } from 'vitest';
import {
  formatKstDate,
  formatCount,
  formatKstDateTime,
  formatMoney,
  formatMonthDay,
  formatQuantity,
} from './format';

describe('formatMoney', () => {
  it.each([
    [84000, '84,000원'],
    [0, '0원'],
    [1821160, '1,821,160원'],
    [-5200, '-5,200원'],
  ])('%d → %s', (amount, text) => {
    expect(formatMoney(amount)).toBe(text);
    expect(formatMoney(amount, 'KRW')).toBe(text);
  });

  it('원 단위 아래는 반올림해 정수로 보인다', () => {
    expect(formatMoney(402.5)).toBe('403원');
  });

  it('반올림하면 0인 음수는 -0원이 아니라 0원', () => {
    expect(formatMoney(-0)).toBe('0원');
    expect(formatMoney(-0.4)).toBe('0원');
    expect(formatMoney(-0.5)).toBe('-1원');
  });

  it('모르는 통화는 undefined 대신 통화 코드를 붙인다', () => {
    expect(formatMoney(1000, 'USD' as 'KRW')).toBe('1,000 USD');
  });
});

describe('formatQuantity', () => {
  it.each([
    [1, '1개'],
    [10000, '10,000개'],
  ])('%d → %s', (quantity, text) => {
    expect(formatQuantity(quantity)).toBe(text);
  });
});

describe('formatKstDateTime', () => {
  it('UTC 일시를 한국 시간으로 보인다', () => {
    expect(formatKstDateTime('2026-11-03T05:30:00Z')).toBe('2026-11-03 14:30');
    expect(formatKstDateTime('2026-10-31T15:05:00Z')).toBe('2026-11-01 00:05');
  });

  it('읽을 수 없는 값은 그대로 돌려준다', () => {
    expect(formatKstDateTime('곧')).toBe('곧');
  });
});

describe('formatMonthDay', () => {
  it('날짜를 월 · 일로 보인다 (앞의 0은 뺀다)', () => {
    expect(formatMonthDay('2026-11-08')).toBe('11월 8일');
    expect(formatMonthDay('2027-01-05')).toBe('1월 5일');
  });

  it('날짜 꼴이 아니면 그대로 돌려준다', () => {
    expect(formatMonthDay('곧')).toBe('곧');
  });
});

describe('formatKstDate', () => {
  it('UTC 일시를 한국 날짜로 보인다 (자정을 넘기면 다음 날)', () => {
    expect(formatKstDate('2026-11-03T05:30:00Z')).toBe('2026-11-03');
    expect(formatKstDate('2026-10-31T15:05:00Z')).toBe('2026-11-01');
  });

  it('읽을 수 없는 값은 그대로 돌려준다', () => {
    expect(formatKstDate('곧')).toBe('곧');
  });
});

describe('formatCount', () => {
  it.each([
    [0, '0건'],
    [7, '7건'],
    [1200, '1,200건'],
  ])('%d → %s', (count, text) => {
    expect(formatCount(count)).toBe(text);
  });
});
