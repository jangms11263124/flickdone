import { describe, expect, it } from 'vitest';
import {
  decodeQuoteNo,
  quoteEditPath,
  quoteOrderPath,
  quoteSheetPath,
} from './quote-route';

describe('quote-route', () => {
  it('주소의 견적 번호를 풀고, 깨진 % 시퀀스는 그대로 둔다', () => {
    expect(decodeQuoteNo('Q-261020-0007')).toBe('Q-261020-0007');
    expect(decodeQuoteNo('Q%2F1')).toBe('Q/1');
    expect(decodeQuoteNo('Q-%E0%A4%A')).toBe('Q-%E0%A4%A');
  });

  it('견적서 · 제작 조건 · 주문 확정 주소는 번호를 다시 인코딩한다', () => {
    expect(quoteSheetPath('Q/1')).toBe('/quotes/Q%2F1');
    expect(quoteEditPath('Q/1')).toBe('/quotes/Q%2F1/edit');
    expect(quoteOrderPath('Q/1')).toBe('/quotes/Q%2F1/order');
  });
});
