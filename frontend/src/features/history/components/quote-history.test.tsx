// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QUOTE_STATUSES,
  quoteStatusDisplay,
} from '@/components/status/status-display';
import {
  chooseOption,
  fillSelectDom,
  optionNames,
} from '@/components/ui/test-select';
import type { QuoteListItem } from '@/features/quotes/utils/quote-list';
import { setAccessToken } from '@/lib/api';
import { fakeBackend, json, type BackendCall } from '@/lib/api/test-backend';
import { QuoteHistory } from './quote-history';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

function quote(
  quoteNo: string,
  patch: Partial<QuoteListItem> = {},
): QuoteListItem {
  return {
    quoteNo,
    status: 'QUOTED',
    revisionNo: 1,
    itemsCount: 3,
    totalWithVat: 57970,
    currency: 'KRW',
    // 아주 먼 날이라 테스트 시각과 관계없이 남은 날이 있다
    expiresAt: '2099-10-26T05:30:00Z',
    createdAt: '2026-10-12T06:10:00Z',
    orderNo: null,
    ...patch,
  };
}

function backend(items: QuoteListItem[], total = items.length) {
  return fakeBackend({
    'GET /api/v1/quotes': () => json(200, { items, page: 1, size: 20, total }),
    'GET /api/v1/orders': () =>
      json(200, { items: [], page: 1, size: 1, total: 0 }),
  });
}

const listCalls = (calls: BackendCall[]) =>
  calls.filter((call) => /\/quotes\?.*size=20/.test(call.path));

fillSelectDom();
beforeEach(() => {
  setAccessToken('token');
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const rowOf = (table: HTMLElement, quoteNo: string) => {
  const row = within(table).getByRole('link', { name: quoteNo }).closest('tr');
  if (!row) throw new Error(`${quoteNo} 줄 없음`);
  return row;
};

describe('QuoteHistory', () => {
  it('견적번호 · 생성일 · 차수 · 합계 · 상태 · 유효기간과 할 일 버튼', async () => {
    backend([
      quote('Q-QUOTED', { revisionNo: 2 }),
      quote('Q-DRAFT', {
        status: 'DRAFT',
        revisionNo: null,
        totalWithVat: null,
        expiresAt: null,
      }),
      quote('Q-REVIEW', { status: 'IN_REVIEW', totalWithVat: null }),
      quote('Q-EXPIRED', {
        status: 'EXPIRED',
        expiresAt: '2026-10-15T05:30:00Z',
      }),
      quote('Q-DONE', {
        status: 'ACCEPTED',
        expiresAt: '2026-11-03T05:30:00Z',
        orderNo: 'ORD-261020-0003',
      }),
    ]);
    render(<QuoteHistory />);
    const table = await screen.findByRole('table', { name: '견적 목록' });

    const quoted = rowOf(table, 'Q-QUOTED');
    expect(quoted.textContent).toContain('2026-10-12');
    expect(quoted.textContent).not.toContain('15:10');
    expect(quoted.textContent).toContain('2차');
    expect(quoted.textContent).toContain('57,970원');
    expect(quoted.textContent).toContain('견적 도착');
    // 유효기간은 남은 날만, 날짜는 마우스를 올리거나 화면 읽기 프로그램으로
    expect(quoted.textContent).toMatch(/\d+일 남음 \(2099-10-26까지\)/);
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

    // 만들던 견적은 02 제작 조건으로 이어 한다. 차수 · 합계 · 유효기간은 없음
    const draft = rowOf(table, 'Q-DRAFT');
    expect(
      within(draft).getByRole('link', { name: 'Q-DRAFT' }).getAttribute('href'),
    ).toBe('/quotes/Q-DRAFT/edit');
    expect(
      within(draft)
        .getByRole('link', { name: 'Q-DRAFT 이어 하기' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-DRAFT/edit');
    expect(within(draft).getAllByText('없음')).toHaveLength(3);

    // 할 일이 없는 견적(검토 중 · 만료 · 주문됨)은 버튼 없이 견적번호로만 연다
    const review = rowOf(table, 'Q-REVIEW');
    expect(review.textContent).toContain('검토 후 확정');
    expect(within(review).getAllByRole('link')).toHaveLength(1);

    const expired = rowOf(table, 'Q-EXPIRED');
    expect(expired.textContent).toContain('2026-10-15');
    expect(expired.textContent).not.toContain('준비 중');
    expect(within(expired).getAllByRole('link')).toHaveLength(1);
    expect(within(table).queryAllByRole('button')).toHaveLength(0);

    // 끝난 견적(주문됨 · 만료)은 줄 전체를 흐리게
    const done = rowOf(table, 'Q-DONE 주문 ORD-261020-0003');
    expect(done.className).toContain('text-muted-foreground');
    expect(quoted.className).not.toContain('text-muted-foreground');
    expect(within(done).getAllByRole('link')).toHaveLength(1);
    // 주문한 견적은 주문번호를 보이고 견적번호가 그 주문(07)으로 연다 (docs/screens.md 5장 97번)
    expect(done.textContent).toContain('주문 ORD-261020-0003');
    expect(
      within(done)
        .getByRole('link', { name: 'Q-DONE 주문 ORD-261020-0003' })
        .getAttribute('href'),
    ).toBe('/orders/ORD-261020-0003');
    expect(quoted.textContent).not.toContain('주문 ORD');
    // 휴대폰 카드도 주문번호를 보이고 카드 전체가 주문으로 연다
    const doneCard = within(
      screen.getByRole('list', { name: '견적 목록' }),
    ).getAllByRole('listitem')[4];
    expect(doneCard.textContent).toContain('주문 ORD-261020-0003');
    expect(
      within(doneCard)
        .getByRole('link', { name: 'Q-DONE 주문 ORD-261020-0003' })
        .getAttribute('href'),
    ).toBe('/orders/ORD-261020-0003');

    // 상태 배지는 아이콘 없이 글자만 (docs/screens.md 5장 19번)
    expect(table.querySelector('[data-slot=badge] svg')).toBeNull();
  });

  it('받은 뒤 기한이 지난 견적 도착은 만료로 보인다', async () => {
    backend([quote('Q-OLD', { expiresAt: '2020-01-01T00:00:00Z' })]);
    render(<QuoteHistory />);
    const row = rowOf(
      await screen.findByRole('table', { name: '견적 목록' }),
      'Q-OLD',
    );

    expect(row.textContent).toContain('만료');
    expect(row.textContent).toContain('2020-01-01');
    expect(within(row).queryByRole('link', { name: /주문하기/ })).toBeNull();
  });

  it('상태 조건 · 페이지를 주소로 부르고, 페이지 이동을 둔다', async () => {
    navigation.search = 'status=QUOTED&page=2';
    const calls = backend([quote('Q-1')], 45);
    render(<QuoteHistory />);

    await screen.findByRole('table', { name: '견적 목록' });
    expect(listCalls(calls)[0].path).toBe(
      '/api/v1/quotes?status=QUOTED&page=2&size=20',
    );
    expect(
      screen.getByRole('link', { name: '다음 페이지' }).getAttribute('href'),
    ).toBe('/quotes?status=QUOTED&page=3');

    // 상태 하나만 고르니 조회 버튼 없이 고르면 바로 반영한다
    expect(screen.queryByRole('button', { name: '조회' })).toBeNull();
    const select = screen.getByRole('combobox', { name: '상태' });
    expect(select.textContent).toBe('견적 도착');
    expect(optionNames(select)).toEqual([
      '전체',
      ...QUOTE_STATUSES.map((status) => quoteStatusDisplay(status).label),
    ]);
    chooseOption(select, '반려');
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/quotes?status=REJECTED',
    );
    // 전체는 조건 없음이다
    chooseOption(select, '전체');
    expect(navigation.router.push).toHaveBeenLastCalledWith('/quotes');
  });

  it('견적이 하나도 없으면 견적 받기를 안내한다', async () => {
    backend([]);
    render(<QuoteHistory />);

    expect(await screen.findByText('아직 받은 견적이 없어요')).toBeTruthy();
    expect(
      screen.getByText('3D 파일을 올리면 바로 자동 견적을 받아요'),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '견적 받기' }).getAttribute('href'),
    ).toBe('/quote/new');
    // 머리에 버튼이 없어 견적 받기 주 버튼은 빈 상태 카드 하나 (docs/screens.md 5장 26번)
    expect(document.body.querySelectorAll('a[href="/quote/new"]')).toHaveLength(
      1,
    );
  });
});
