import { describe, expect, it } from 'vitest';
import { draftQuote } from '../utils/test-interpret';
import { choicePriceContext, type ItemPriceState } from './use-choice-prices';

describe('choicePriceContext', () => {
  const items = draftQuote().items;
  const states =
    (map: Record<number, ItemPriceState>) =>
    (itemNo: number): ItemPriceState =>
      map[itemNo] ?? 'ready';

  it('다른 품목 조건을 함께 보내고, 분석 중인 다른 품목이 있으면 기다린다', () => {
    const ready = choicePriceContext(items, 1, states({}));
    expect(ready.waiting).toBe(false);
    expect(ready.others.map((o) => o.itemNo)).toEqual(
      items
        .filter(
          (i) => i.itemNo !== 1 && i.options.materialCode && i.options.quantity,
        )
        .map((i) => i.itemNo),
    );
    const waiting = choicePriceContext(items, 1, states({ 2: 'waiting' }));
    expect(waiting.waiting).toBe(true);
    // 고른 품목 자신이 분석 중인 것은 기다림이 아니다(그 품목은 priceable로 막는다)
    expect(choicePriceContext(items, 2, states({ 2: 'waiting' })).waiting).toBe(
      false,
    );
  });

  it('다른 품목이 계산할 수 없게 되면(분석 실패 등) 합계가 달라져 키가 바뀐다', () => {
    const a = choicePriceContext(items, 1, states({}));
    const b = choicePriceContext(items, 1, states({ 2: 'off' }));
    expect(a.key).not.toBe(b.key);
    expect(b.waiting).toBe(false);
  });
});
