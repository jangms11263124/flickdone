// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, countCalls, fakeBackend } from '@/lib/api/test-backend';
import type { QuoteListItem } from '../utils/quote-list';
import { RecentQuotes } from './recent-quotes';

afterEach(cleanup);

// 2026-10-22 10:00 (KST)
const NOW = Date.parse('2026-10-22T01:00:00Z');

function quote(
  quoteNo: string,
  patch: Partial<QuoteListItem> = {},
): QuoteListItem {
  return {
    quoteNo,
    status: 'QUOTED',
    revisionNo: 1,
    itemsCount: 2,
    totalWithVat: 57970,
    currency: 'KRW',
    expiresAt: '2026-10-26T05:30:00Z',
    createdAt: '2026-10-12T06:10:00Z',
    orderNo: null,
    ...patch,
  };
}

const cardOf = (quoteNo: string) => {
  const card = screen.getByText(quoteNo).closest('li');
  if (!card) throw new Error(`${quoteNo} 카드 없음`);
  return card;
};

describe('RecentQuotes', () => {
  it('최근 견적을 카드로 보이고, 전체 보기는 08 견적 탭으로', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[
          quote('Q-QUOTED'),
          quote('Q-REVIEW', { status: 'IN_REVIEW', totalWithVat: null }),
          quote('Q-DRAFT', {
            status: 'DRAFT',
            revisionNo: null,
            totalWithVat: null,
            expiresAt: null,
          }),
        ]}
      />,
    );

    expect(
      screen.getByRole('heading', { name: '최근 견적 이어 하기' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '전체 보기' }).getAttribute('href'),
    ).toBe('/quotes');

    const quoted = cardOf('Q-QUOTED');
    expect(quoted.textContent).toContain('57,970원');
    // 머리글 없는 카드라 무엇이 남았는지 함께 쓰고, 상태 · 주문하기와 겹치는 '견적 확인 대기'는 쓰지 않는다
    expect(quoted.textContent).toContain('4일 후 만료');
    expect(quoted.textContent).not.toContain('견적 확인 대기');
    // 카드(견적번호)는 견적서로, 할 일 버튼은 주문 확정(05-3)으로
    expect(
      within(quoted)
        .getByRole('link', { name: 'Q-QUOTED' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-QUOTED');
    expect(
      within(quoted)
        .getByRole('link', { name: 'Q-QUOTED 주문하기' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-QUOTED/order');

    const review = cardOf('Q-REVIEW');
    // 금액 자리는 금액이 있을 때만. 금액처럼 보이는 '검토 후 확정'은 쓰지 않는다
    expect(review.textContent).not.toContain('검토 후 확정');
    expect(review.textContent).toContain('운영자가 확인하고 있어요');
    // 할 일이 없으면 견적번호 링크만
    expect(within(review).getAllByRole('link')).toHaveLength(1);

    const draft = cardOf('Q-DRAFT');
    expect(draft.textContent).toContain('제작 조건 입력 중 · 품목 2개');
    expect(
      within(draft)
        .getByRole('link', { name: 'Q-DRAFT 이어 하기' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-DRAFT/edit');

    // 상태는 아이콘 없이 글자만 (docs/screens.md 5장 19 · 27번)
    expect(
      screen
        .getByRole('region', { name: '최근 견적 이어 하기' })
        .querySelector('svg'),
    ).toBeNull();
  });

  it('유효기간이 없는 견적 도착은 둘째 줄에 아무것도 쓰지 않고 주문하기만 둔다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[quote('Q-NOEXP', { expiresAt: null })]}
      />,
    );

    const card = cardOf('Q-NOEXP');
    expect(card.textContent).not.toContain('만료');
    expect(card.textContent).not.toContain('·');
    expect(
      within(card).getByRole('link', { name: 'Q-NOEXP 주문하기' }),
    ).toBeTruthy();
  });
});

describe('RecentQuotes 견적 버리기 (S15P31D110-300)', () => {
  beforeEach(() => setAccessToken('token'));
  afterEach(() => vi.unstubAllGlobals());

  const draft = (quoteNo: string) =>
    quote(quoteNo, {
      status: 'DRAFT',
      revisionNo: null,
      totalWithVat: null,
      expiresAt: null,
    });

  it('다시 불러올 수 있을 때(refresh)만 작성 중 견적에 휴지통을 둔다', () => {
    const { rerender } = render(
      <RecentQuotes loadedAt={NOW} quotes={[draft('Q-DRAFT'), quote('Q-1')]} />,
    );
    expect(screen.queryByRole('button', { name: /버리기$/ })).toBeNull();

    rerender(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[draft('Q-DRAFT'), quote('Q-1')]}
        refresh={async () => {}}
      />,
    );
    expect(
      screen
        .getAllByRole('button', { name: /버리기$/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Q-DRAFT 버리기']);
  });

  it('버리면 그 견적을 버리고 목록을 다시 부른 뒤 창을 닫는다', async () => {
    const calls = fakeBackend({
      'DELETE /api/v1/quotes/Q-DRAFT': () =>
        new Response(null, { status: 204 }),
    });
    const refresh = vi.fn(async () => {});
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[draft('Q-DRAFT'), draft('Q-NEXT')]}
        refresh={refresh}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Q-DRAFT 버리기' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('견적을 버릴까요?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '버리기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-DRAFT')).toBe(1);
    expect(refresh).toHaveBeenCalledWith('Q-DRAFT');
  });

  it('견적 받기를 마친 견적(409)은 목록만 다시 부르고 창 안에 알린다', async () => {
    fakeBackend({
      'DELETE /api/v1/quotes/Q-DRAFT': () =>
        apiError(409, 'QUOTE_NOT_EDITABLE'),
    });
    const refresh = vi.fn(async () => {});
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[draft('Q-DRAFT')]}
        refresh={refresh}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Q-DRAFT 버리기' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '버리기' }));

    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '견적 상태가 바뀌었어요',
    );
    expect(refresh).toHaveBeenCalledWith();
  });
});
