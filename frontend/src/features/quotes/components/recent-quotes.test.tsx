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

// 접은 줄을 눌러 목록을 펼친다
const expand = () =>
  fireEvent.click(screen.getByRole('button', { name: '이어 할 견적' }));

// 목록 위 한 줄(제목 · 알림 · 전체 보기). 숨긴 목록은 빼고 본다
const summaryLine = (name: string) => {
  const line = screen.getByRole('heading', { name }).parentElement;
  if (!line) throw new Error(`${name} 줄 없음`);
  return line;
};

const cardOf = (quoteNo: string) => {
  const card = document
    .querySelector(`[data-quote-link="${quoteNo}"]`)
    ?.closest('li');
  if (!card) throw new Error(`${quoteNo} 카드 없음`);
  return card;
};

describe('RecentQuotes', () => {
  it('첫 파일 이름이 없는 기존 견적도 나머지 파일 수를 보인다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[
          quote('Q-UNNAMED', { fileNames: [null, 'part.stl'], itemsCount: 2 }),
        ]}
      />,
    );
    expand();
    expect(screen.getByText('이름 없는 파일')).toBeTruthy();
    expect(screen.getByText('외 1개')).toBeTruthy();
  });
  it('여러 파일은 첫 파일 이름과 나머지 개수를 보인다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[
          quote('Q-MANY', {
            fileNames: ['bracket.v2.STL', 'housing.obj'],
            itemsCount: 2,
          }),
          quote('Q-ONE', { fileNames: ['single.stl'], itemsCount: 1 }),
        ]}
      />,
    );
    expand();
    expect(
      within(cardOf('Q-MANY')).getByRole('link', { name: 'bracket.v2 외 1개' }),
    ).toBeTruthy();
    expect(cardOf('Q-MANY').textContent).not.toContain('Q-MANY');
    expect(cardOf('Q-MANY').textContent).not.toContain('.STL');
    expect(within(cardOf('Q-MANY')).getByText('외 1개')).toBeTruthy();
    expect(screen.queryByText('housing.obj')).toBeNull();
    expect(within(cardOf('Q-ONE')).getByText('single')).toBeTruthy();
    expect(cardOf('Q-ONE').textContent).not.toContain('외 0개');
  });
  it('처음엔 접은 한 줄(가장 급한 유효기간), 누르면 모든 견적과 전체 보기를 펼친다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[
          quote('Q-LATER', { expiresAt: '2026-10-30T05:30:00Z' }),
          quote('Q-SOON', { expiresAt: '2026-10-23T05:30:00Z' }),
          quote('Q-REVIEW', { status: 'IN_REVIEW', totalWithVat: null }),
        ]}
      />,
    );

    // 견적 수는 쓰지 않는다 (S15P31D110-380)
    const toggle = screen.getByRole('button', { name: '이어 할 견적' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('heading', { name: '이어 할 견적' })).toBeTruthy();
    // 접힌 동안은 목록 · 전체 보기를 숨기고, 곧 끝나는 견적 도착 중 가장 급한 하나만 알린다
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('link', { name: '전체 보기' })).toBeNull();
    const line = summaryLine('이어 할 견적');
    expect(line.textContent).toContain('주문 가능 · 1일 후 만료');
    expect(line.textContent).not.toContain('8일 후 만료');
    // 펼치지 않고 바로 할 일(주문하기)로 간다. 이름은 보이는 글자로 시작한다
    const urgent = within(line).getByRole('link', {
      name: '주문 가능 · 1일 후 만료, Q-SOON 주문하기',
    });
    expect(urgent.getAttribute('href')).toBe('/quotes/Q-SOON/order');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list').id).toBe(
      toggle.getAttribute('aria-controls'),
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('link', { name: '전체 보기' })).toBeTruthy();
    // 펼치면 줄마다 유효기간이 보여 위의 알림은 거둔다
    expect(line.textContent).not.toContain('주문 가능 · 1일 후 만료');
  });

  it('곧 끝나는 주문 가능 견적이 없으면 접은 줄에는 제목만 둔다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[quote('Q-LATER', { expiresAt: '2026-10-30T05:30:00Z' })]}
      />,
    );
    expect(summaryLine('이어 할 견적').textContent).toBe('이어 할 견적');
  });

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
    expand();

    expect(
      screen.getByRole('link', { name: '전체 보기' }).getAttribute('href'),
    ).toBe('/quotes');

    const quoted = cardOf('Q-QUOTED');
    expect(quoted.textContent).not.toContain('주문 가능');
    expect(quoted.querySelector('[data-status]')).toBeNull();
    expect(quoted.textContent).toContain('57,970원');
    // 머리글 없는 카드라 무엇이 남았는지 함께 쓰고, 상태 · 주문하기와 겹치는 '견적 확인 대기'는 쓰지 않는다
    expect(quoted.textContent).toContain('4일 후 만료');
    expect(quoted.textContent).not.toContain('견적 확인 대기');
    // 카드(견적번호)는 견적서(05)로 가고, 거기서 주문한다. '주문하기'는 따로 두지 않는다(그 자리는 휴지통)
    expect(within(quoted).getByRole('link').getAttribute('href')).toBe(
      '/quotes/Q-QUOTED',
    );
    expect(within(quoted).getAllByRole('link')).toHaveLength(1);

    const review = cardOf('Q-REVIEW');
    // 금액 자리는 금액이 있을 때만. 금액처럼 보이는 '검토 후 확정'은 쓰지 않는다
    expect(review.textContent).not.toContain('검토 후 확정');
    expect(review.textContent).toContain('운영자가 확인하고 있어요');
    // 할 일이 없으면 견적번호 링크만
    expect(within(review).getAllByRole('link')).toHaveLength(1);

    const draft = cardOf('Q-DRAFT');
    expect(draft.textContent).toContain('제작 조건 입력 중 · 품목 2개');
    // 줄 어디를 눌러도 이어 하므로(견적번호 링크가 줄 전체) '이어 하기' 링크는 두지 않는다 (S15P31D110-344)
    expect(within(draft).getByRole('link').getAttribute('href')).toBe(
      '/quotes/Q-DRAFT/edit',
    );
    expect(within(draft).queryByRole('link', { name: /이어 하기/ })).toBeNull();

    // 상태는 아이콘 없이 글자만 (docs/screens.md 5장 19 · 27번).
    // 줄 끝 ›는 두지 않는다(그 자리는 작성 중 견적의 휴지통, refresh가 없으면 휴지통도 없다, S15P31D110-380)
    expect(screen.getByRole('list').querySelectorAll('svg')).toHaveLength(0);
  });

  it('이어 할 견적이 많아도 모두 한 줄 카드로 두고 옆으로 민다 (S15P31D110-380)', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={Array.from({ length: 7 }, (_, index) =>
          quote(`Q-${index + 1}`),
        )}
      />,
    );
    expand();
    const list = screen.getByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
    expect(list.className).toContain('overflow-x-auto');
    expect(list.className).not.toContain('flex-wrap');
  });

  it('유효기간이 없는 주문 가능은 둘째 줄에 아무것도 쓰지 않고 금액만 둔다', () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[quote('Q-NOEXP', { expiresAt: null })]}
      />,
    );
    expand();

    const card = cardOf('Q-NOEXP');
    expect(card.textContent).not.toContain('만료');
    expect(card.textContent).not.toContain('·');
    expect(card.textContent).toContain('57,970원');
    expect(within(card).queryByRole('link', { name: /주문하기/ })).toBeNull();
  });
});

describe('RecentQuotes 옆으로 밀기 (S15P31D110-380)', () => {
  // jsdom은 배치를 하지 않아 넘치는 줄을 흉내 낸다: 보이는 폭 600, 전체 1200
  const layout = (scrollLeft: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockReturnValue(
      scrollLeft,
    );
  };
  const originalScrollBy = HTMLElement.prototype.scrollBy;
  afterEach(() => {
    vi.restoreAllMocks();
    HTMLElement.prototype.scrollBy = originalScrollBy;
  });

  it('넘치면 전체 보기 옆에 ‹ ›를 두고, 누르면 카드 한 장씩 민다. 휠은 페이지에 둔다', () => {
    layout(0);
    const scrollBy = vi.fn();
    HTMLElement.prototype.scrollBy = scrollBy;
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={Array.from({ length: 6 }, (_, index) =>
          quote(`Q-${index + 1}`),
        )}
      />,
    );
    expand();
    const list = screen.getByRole('list');
    const prev = screen.getByRole('button', { name: '이전 견적 보기' });
    const next = screen.getByRole('button', { name: '다음 견적 보기' });
    expect(next.getAttribute('aria-controls')).toBe(list.id);
    // 맨 앞이라 이전은 흐리고 눌러도 움직이지 않는다(포커스를 잃지 않게 disabled는 쓰지 않는다)
    expect(prev.getAttribute('aria-disabled')).toBe('true');
    expect(prev.hasAttribute('disabled')).toBe(false);
    fireEvent.click(prev);
    expect(scrollBy).not.toHaveBeenCalled();
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenCalledWith(
      expect.objectContaining({ left: expect.any(Number) }),
    );
    expect(scrollBy.mock.calls[0][0].left).toBeGreaterThan(0);
    // 세로 휠은 가로 밀기로 바꾸지 않는다(페이지가 내려간다)
    const wheel = new WheelEvent('wheel', {
      deltaY: 100,
      bubbles: true,
      cancelable: true,
    });
    list.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });

  it('넘치지 않으면 ‹ ›를 두지 않는다', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(600);
    render(<RecentQuotes loadedAt={NOW} quotes={[quote('Q-1')]} />);
    expand();
    expect(screen.queryByRole('button', { name: '다음 견적 보기' })).toBeNull();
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

  it('다시 불러올 수 있을 때(refresh)만 작성 중 · 주문 가능 견적에 휴지통을 둔다', () => {
    const quotes = [
      draft('Q-DRAFT'),
      quote('Q-1'),
      quote('Q-REVIEW', { status: 'IN_REVIEW', totalWithVat: null }),
    ];
    const { rerender } = render(
      <RecentQuotes loadedAt={NOW} quotes={quotes} />,
    );
    expand();
    expect(screen.queryByRole('button', { name: /삭제$/ })).toBeNull();

    rerender(
      <RecentQuotes loadedAt={NOW} quotes={quotes} refresh={async () => {}} />,
    );
    // 검토 중은 버릴 수 없어 두지 않는다
    expect(
      screen
        .getAllByRole('button', { name: /삭제$/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Q-DRAFT 삭제', 'Q-1 삭제']);
    // 주문 가능 카드는 금액 오른쪽 끝에 휴지통
    const card = cardOf('Q-1');
    const trash = within(card).getByRole('button', { name: 'Q-1 삭제' });
    expect(card.lastElementChild?.contains(trash)).toBe(true);
    expect(trash.parentElement?.previousElementSibling?.textContent).toContain(
      '57,970원',
    );
  });

  it('주문 가능 견적도 버리면 확인 창에 금액을 보이고 지운 뒤 목록을 다시 부른다', async () => {
    const calls = fakeBackend({
      'DELETE /api/v1/quotes/Q-1': () => new Response(null, { status: 204 }),
    });
    const refresh = vi.fn(async () => {});
    render(
      <RecentQuotes loadedAt={NOW} quotes={[quote('Q-1')]} refresh={refresh} />,
    );
    expand();

    fireEvent.click(screen.getByRole('button', { name: 'Q-1 삭제' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('파일 2개 · 57,970원 · 2026-10-12');
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-1')).toBe(1);
    expect(refresh).toHaveBeenCalledWith('Q-1');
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
    expand();

    fireEvent.click(screen.getByRole('button', { name: 'Q-DRAFT 삭제' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('견적을 삭제할까요?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-DRAFT')).toBe(1);
    expect(refresh).toHaveBeenCalledWith('Q-DRAFT');
  });

  it('파일이 없는 작성 중 견적은 확인 창에 파일 수를 쓰지 않는다', async () => {
    render(
      <RecentQuotes
        loadedAt={NOW}
        quotes={[{ ...draft('Q-EMPTY'), itemsCount: 0 }]}
        refresh={async () => {}}
      />,
    );
    expand();

    fireEvent.click(screen.getByRole('button', { name: 'Q-EMPTY 삭제' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Q-EMPTY2026-10-12');
    expect(dialog.textContent).not.toContain('파일 0개');
  });

  it('그사이 검토 중이 된 견적(409)은 목록만 다시 부르고 창 안에 알린다', async () => {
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
    expand();

    fireEvent.click(screen.getByRole('button', { name: 'Q-DRAFT 삭제' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('견적 상태가 바뀌었어요');
    expect(alert.textContent).toContain(
      '검토 중이거나 주문한 견적은 삭제할 수 없어요.',
    );
    expect(refresh).toHaveBeenCalledWith();
  });
});
