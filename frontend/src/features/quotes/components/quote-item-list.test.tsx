// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { dfmCheck, sheetItem } from '../utils/test-quote-sheet';
import { QuoteItemList } from './quote-item-list';

afterEach(cleanup);

/** 품목을 고르는 버튼(aria-pressed). 같은 이름이 들어간 연필은 빼고 찾는다 */
const itemButton = (name: string) => {
  const found = screen
    .getAllByRole('button', { name: new RegExp(name) })
    .find((button) => button.hasAttribute('aria-pressed'));
  if (!found) throw new Error(`${name} 품목 버튼이 없어요`);
  return found;
};

describe('QuoteItemList', () => {
  it('제작 가능 품목은 표시 없이, 경고 품목은 개수 없이 경고만 (개수는 견적 금액 상자에)', () => {
    const warned = sheetItem(2, [
      dfmCheck({ ruleCode: 'MIN_WALL', ackRequired: true }),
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
      itemButton(name).querySelector<HTMLElement>('[data-slot=badge]');
    expect(badgeOf('part-1.stl')).toBeNull();
    expect(badgeOf('part-2.stl')?.textContent).toBe('경고');
    expect(badgeOf('part-2.stl')?.dataset.tone).toBe('warning');
    expect(badgeOf('part-3.stl')?.textContent).toBe('제작 어려움');
    expect(screen.queryByText('제작 가능')).toBeNull();
  });

  it('WARN이 모두 동의가 필요 없으면(ackRequired=false) 경고 대신 흐린 안내, 제작 가능은 쓰지 않는다 (S15P31D110-368)', () => {
    const noticeOnly = sheetItem(1, [dfmCheck({ ruleCode: 'MIN_FEATURE' })]);
    const mixed = sheetItem(2, [
      dfmCheck({ ruleCode: 'MIN_FEATURE' }),
      dfmCheck({ ruleCode: 'MIN_WALL', ackRequired: true }),
    ]);
    // 판정만 WARN이고 WARN 규칙이 없으면 근거가 없어 경고 그대로
    const unlisted = {
      ...sheetItem(3),
      dfm: { verdict: 'WARN' as const, checks: [] },
    };
    render(
      <QuoteItemList
        items={[noticeOnly, mixed, unlisted]}
        names={null}
        selectedNo={1}
        onSelect={() => undefined}
      />,
    );

    const badgeOf = (name: string) =>
      itemButton(name).querySelector<HTMLElement>('[data-slot=badge]');
    expect(badgeOf('part-1.stl')?.textContent).toBe('안내');
    expect(badgeOf('part-1.stl')?.dataset.tone).toBe('muted');
    expect(badgeOf('part-2.stl')?.textContent).toBe('경고');
    expect(badgeOf('part-3.stl')?.textContent).toBe('경고');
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
    const button = (name: string) => itemButton(name);
    expect(button('part-1.stl').textContent).not.toContain('금액 확인 중');
    expect(button('part-2.stl').textContent).toContain('금액 확인 중');
  });

  it('모델 파일 받기 아이콘은 두지 않고 연필만 둔다 (S15P31D110-449)', () => {
    render(
      <QuoteItemList
        items={[sheetItem(1), sheetItem(2)]}
        names={null}
        selectedNo={1}
        onSelect={() => undefined}
        onRenamed={() => undefined}
      />,
    );

    expect(screen.queryByRole('button', { name: /파일 받기/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /이름 바꾸기/ })).toHaveLength(
      2,
    );
  });
});
