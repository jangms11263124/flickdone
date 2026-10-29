import { describe, expect, it } from 'vitest';
import { formatMoney, formatQuantity } from './format';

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
