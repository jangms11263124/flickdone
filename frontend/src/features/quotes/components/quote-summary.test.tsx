// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dfmCheck,
  quoteSheetFixture,
  sheetItem,
} from '../utils/test-quote-sheet';
import { QuoteSummary } from './quote-summary';

afterEach(cleanup);

const card = () => screen.getByRole('complementary', { name: '견적 금액' });

describe('견적 금액 카드 (S15P31D110-333)', () => {
  const quote = quoteSheetFixture({ items: [sheetItem(1), sheetItem(2)] });

  it("합계(부가세 포함)를 맨 위에 크게 두고, 구성은 닫힌 '금액 구성' 안에 둔다", () => {
    render(<QuoteSummary quote={quote} showOrderWarnings />);

    const [top] = card().querySelectorAll('dl');
    expect(top?.textContent).toBe('합계부가세 포함27,720원');
    expect(top?.querySelector('.text-price')).not.toBeNull();
    const details = card().querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('금액 구성');
    // 주문 확정 · 주문 상세와 같은 순서 · 이름. 반올림은 바로 위 줄과 이어 말한다
    expect(details.querySelector('dl')?.textContent).toBe(
      '품목 금액 합계 (2품목)25,186원' +
        '부가세 전 금액품목 금액 합계를 100원 단위로 반올림25,200원' +
        '부가세 (10%)2,520원',
    );
    // 합계는 카드에 한 번만
    expect(card().textContent?.match(/27,720원/g)).toHaveLength(1);
  });

  it("금액 미정 품목이 있으면 '부분 합계'와 정해진 품목 수를 쓴다", () => {
    const unpriced = { ...sheetItem(2), price: null };
    render(
      <QuoteSummary
        quote={quoteSheetFixture({
          items: [sheetItem(1), unpriced],
          summary: { ...quote.summary, partial: true },
        })}
        showOrderWarnings={false}
      />,
    );

    expect(card().querySelector('dl')?.textContent).toBe(
      '부분 합계부가세 포함27,720원',
    );
    expect(card().querySelector('details')?.textContent).toContain(
      '품목 금액 합계 (2품목 중 1품목)25,186원',
    );
  });

  it('합계 줄을 아래 바가 볼 수 있게 넘겨준다', () => {
    const totalRef = vi.fn();
    render(
      <QuoteSummary quote={quote} showOrderWarnings totalRef={totalRef} />,
    );

    expect(totalRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
    expect(totalRef.mock.calls[0]?.[0].textContent).toBe(
      '합계부가세 포함27,720원',
    );
  });

  it('경고 품목 번호는 누르는 곳을 44px까지 넓히고, 누르면 그 품목을 고른다', () => {
    const onSelectItem = vi.fn();
    render(
      <QuoteSummary
        quote={quoteSheetFixture({
          items: [
            sheetItem(1, [dfmCheck({ ackRequired: true })]),
            sheetItem(2),
          ],
        })}
        showOrderWarnings
        onSelectItem={onSelectItem}
      />,
    );

    const button = screen.getByRole('button', { name: '품목 01 경고 보기' });
    // 보이는 크기 32×28(min-w-8 · min-h-7) + ::after 위아래 8px · 좌우 6px = 44×44
    expect(button.className).toContain('relative');
    expect(button.className).toContain('after:absolute');
    expect(button.className).toContain('after:-inset-y-2');
    expect(button.className).toContain('after:-inset-x-1.5');
    fireEvent.click(button);
    expect(onSelectItem).toHaveBeenCalledWith(1);
  });

  it('동의가 필요 없는 WARN만 있으면 노란 경고 상자 대신 흐린 안내 한 줄 (S15P31D110-368)', () => {
    render(
      <QuoteSummary
        quote={quoteSheetFixture({
          items: [
            sheetItem(1, [
              dfmCheck({ ruleCode: 'MIN_FEATURE', ackRequired: false }),
            ]),
          ],
        })}
        showOrderWarnings
      />,
    );

    const notice = screen.getByText(
      '검사 안내가 있어요. 주문할 때 따로 동의하지 않아도 돼요.',
    );
    expect(notice.className).toContain('text-muted-foreground');
    expect(card().textContent).not.toContain('경고');
    expect(card().querySelector('.bg-warning-bg')).toBeNull();
    expect(screen.queryByRole('button', { name: /경고 보기/ })).toBeNull();
  });

  it.each([false, true])(
    '안내용 WARN 포함 여부(%s)와 관계없이 동의가 필요한 경고만 센다',
    (includeNotice) => {
      render(
        <QuoteSummary
          quote={quoteSheetFixture({
            items: [
              sheetItem(1, [dfmCheck({ ackRequired: true })]),
              sheetItem(2, [
                dfmCheck({ ackRequired: true }),
                ...(includeNotice
                  ? [dfmCheck({ ruleCode: 'MIN_FEATURE', ackRequired: false })]
                  : []),
              ]),
            ],
          })}
          showOrderWarnings
        />,
      );

      expect(screen.getByText('경고 2개, 주문은 할 수 있어요')).toBeTruthy();
      expect(card().textContent).toContain(
        '주문할 때 하나씩 확인하고 동의해요.',
      );
      expect(card().textContent).not.toContain('따로 동의하지 않아도');
    },
  );
});
