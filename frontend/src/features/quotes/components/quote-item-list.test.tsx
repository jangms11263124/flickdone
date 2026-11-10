// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { dfmCheck, sheetItem } from '../utils/test-quote-sheet';
import { QuoteItemList } from './quote-item-list';

afterEach(cleanup);

describe('QuoteItemList', () => {
  it('제작 가능 품목은 표시 없이, 경고 품목은 개수 없이 경고만 (개수는 견적 금액 상자에)', () => {
    const warned = sheetItem(2, [
      dfmCheck({ ruleCode: 'MIN_WALL' }),
      dfmCheck({ ruleCode: 'OVERHANG' }),
    ]);
    const failed = {
      ...sheetItem(3),
      dfm: { verdict: 'FAIL' as const, checks: [] },
    };
    render(
      <QuoteItemList
        items={[sheetItem(1), warned, failed]}
        names={null}
        selectedNo={1}
        onSelect={() => undefined}
      />,
    );

    const badgeOf = (name: string) =>
      screen
        .getByRole('button', { name: new RegExp(name) })
        .querySelector('[data-slot=badge]');
    expect(badgeOf('part-1.stl')).toBeNull();
    expect(badgeOf('part-2.stl')?.textContent).toBe('경고');
    expect(badgeOf('part-2.stl')?.getAttribute('data-tone')).toBe('warning');
    expect(badgeOf('part-3.stl')?.textContent).toBe('제작 어려움');
    expect(screen.queryByText('제작 가능')).toBeNull();
  });

  it('품목 금액(부가세 전)은 목록에 두지 않고, 금액을 정하지 못한 품목만 알린다 (S15P31D110-330)', () => {
    render(
      <QuoteItemList
        items={[sheetItem(1), { ...sheetItem(2), price: null }]}
        names={null}
        selectedNo={1}
        onSelect={() => undefined}
      />,
    );

    expect(screen.queryByText(/원$/)).toBeNull();
    const button = (name: string) =>
      screen.getByRole('button', { name: new RegExp(name) });
    expect(button('part-1.stl').textContent).not.toContain('금액 확인 중');
    expect(button('part-2.stl').textContent).toContain('금액 확인 중');
  });
});
