import { describe, expect, it } from 'vitest';
import { itemConditionsLine } from './chat-reply';
import { FUTURE_DATE, catalog, draftQuote } from './test-interpret';

describe('itemConditionsLine', () => {
  it('재질 · 수량 · 후처리 · 수령일(월-일)을 잇고, 빈 칸은 고를 것을 알린다', () => {
    const [first, second] = draftQuote().items;
    expect(itemConditionsLine(first, catalog, FUTURE_DATE)).toBe(
      '스탠다드 그레이 · 2개 · 도색 · 11-06',
    );
    expect(itemConditionsLine(second, catalog, null)).toBe(
      '재질 선택 필요 · 수량 선택 필요 · 기본 후처리',
    );
  });
});
