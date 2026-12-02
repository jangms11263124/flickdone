// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { dfmCheck, sheetItem } from '../utils/test-quote-sheet';
import { QuoteItemDetail } from './quote-item-detail';

afterEach(cleanup);

describe('QuoteItemDetail 제작 전 확인할 점 (5차 QA 13번)', () => {
  it.each(['SKIPPED', 'NOTICE', 'constructor', '__proto__'])(
    '명세에 없는 판정 %s는 운영자 확인으로 표시하고 나머지 견적도 유지한다',
    (verdict) => {
      const check = dfmCheck({});
      Object.assign(check, { ruleCode: 'NEW_RULE', verdict });
      render(<QuoteItemDetail item={sheetItem(1, [check])} />);

      const badge = screen
        .getByText('운영자 확인')
        .closest<HTMLElement>('[data-slot="badge"]');
      expect(badge?.dataset.tone).toBe('plain');
      expect(badge?.querySelector('svg')).toBeNull();
      expect(screen.getByText('단가 내역')).toBeTruthy();
      expect(screen.getByText('기타 제작 검사')).toBeTruthy();
    },
  );

  it('통과가 아닌 규칙만 판정마다 색 바탕과 아이콘을 붙여 보인다: 안내 파랑 · 경고 노랑 · 제작 어려움 빨강', () => {
    render(
      <QuoteItemDetail
        item={sheetItem(1, [
          dfmCheck({ ruleCode: 'BUILD_VOLUME', verdict: 'PASS' }),
          dfmCheck({ ruleCode: 'MIN_FEATURE', verdict: 'WARN' }),
          dfmCheck({
            ruleCode: 'OVERHANG',
            verdict: 'WARN',
            ackRequired: true,
          }),
          dfmCheck({ ruleCode: 'MIN_WALL', verdict: 'FAIL' }),
        ])}
      />,
    );
    const section = screen.getByRole('region', {
      name: '제작 전 확인할 점',
    });
    const badge = (label: string) =>
      within(section)
        .getByText(label)
        .closest<HTMLElement>('[data-slot="badge"]');
    const expected = [
      ['안내', 'info'],
      ['경고', 'warning'],
      ['제작 어려움', 'danger'],
    ] as const;
    for (const [label, tone] of expected) {
      const element = badge(label);
      expect(element?.dataset.tone).toBe(tone);
      // 색만으로 구분하지 않게 아이콘을 함께 둔다
      expect(element?.querySelector('svg')).toBeTruthy();
    }
    // 통과한 규칙은 줄을 두지 않는다 (S15P31D110-448)
    expect(within(section).queryByText('통과')).toBeNull();
    expect(within(section).queryByText('장비 크기')).toBeNull();
    expect(within(section).getAllByRole('listitem')).toHaveLength(3);
  });
});

describe('QuoteItemDetail 통과 품목 (S15P31D110-448)', () => {
  it('통과한 규칙만 있으면 제작 전 확인할 점 카드를 두지 않는다', () => {
    render(
      <QuoteItemDetail
        item={sheetItem(1, [
          dfmCheck({ ruleCode: 'BUILD_VOLUME', verdict: 'PASS' }),
          dfmCheck({ ruleCode: 'MIN_WALL', verdict: 'PASS' }),
        ])}
      />,
    );
    expect(screen.getByText('단가 내역')).toBeTruthy();
    expect(screen.queryByText('제작 전 확인할 점')).toBeNull();
    expect(screen.queryByText('확인할 문제가 없어요.')).toBeNull();
  });

  it('규칙 목록이 빈 통과 품목도 카드를 두지 않는다', () => {
    render(<QuoteItemDetail item={sheetItem(1)} />);
    expect(screen.queryByText('제작 전 확인할 점')).toBeNull();
  });

  it('자동으로 검사하지 못한 품목은 카드를 남겨 운영자가 확인한다고 알린다', () => {
    const item = sheetItem(1);
    render(
      <QuoteItemDetail
        item={{ ...item, dfm: { verdict: null, checks: [] } }}
      />,
    );
    const section = screen.getByRole('region', {
      name: '제작 전 확인할 점',
    });
    expect(section.textContent).toContain(
      '자동으로 검사하지 못했어요. 운영자가 확인해요.',
    );
  });
});
