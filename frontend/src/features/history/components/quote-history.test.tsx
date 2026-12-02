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
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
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
  it('견적번호 · 생성일 · 품목 · 금액 · 상태 · 유효기간과 할 일 버튼', async () => {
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

    // 다 받으면 건수를 알린다
    expect(screen.getByRole('status').textContent).toBe('견적 5건');
    // 칸 순서 · 너비는 주문 탭과 같다(상태가 번호 바로 다음, 품목은 금액 앞, QA 107).
    // 파일 이름이 없으면 품목 수로 알아보게 한다
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      '견적번호',
      '상태',
      '생성일',
      '주문 기한',
      '품목',
      '금액VAT 포함',
      '할 일',
    ]);

    const quoted = rowOf(table, 'Q-QUOTED');
    expect(quoted.textContent).toContain('품목 3건');
    // 견적번호 링크가 줄 전체를 덮는다. 할 일 버튼은 그 위에 둔다
    expect(quoted.className).toContain('relative');
    expect(
      within(quoted).getByRole('link', { name: 'Q-QUOTED' }).className,
    ).toContain('after:inset-0');
    expect(quoted.textContent).toContain('2026-10-12');
    expect(quoted.textContent).not.toContain('15:10');
    // 차수('2번째 견적')는 목록에 쓰지 않는다 (QA 109)
    expect(quoted.textContent).not.toContain('번째');
    expect(quoted.textContent).toContain('57,970원');
    expect(quoted.textContent).toContain('주문 가능');
    // 유효기간은 남은 날만, 날짜는 마우스를 올리거나 화면 읽기 프로그램으로
    expect(quoted.textContent).toMatch(/\d일 남음 \(2099-10-26까지\)/);
    expect(
      within(quoted)
        .getByRole('link', { name: 'Q-QUOTED' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-QUOTED');
    // 견적 도착 · 작성 중은 줄을 눌러 가므로 주문하기 · 이어 하기 버튼을 두지 않는다 (S15P31D110-380)
    expect(within(quoted).getAllByRole('link')).toHaveLength(1);

    // 만들던 견적은 02 제작 조건으로 이어 한다. 합계 · 유효기간은 없음
    const draft = rowOf(table, 'Q-DRAFT');
    expect(
      within(draft).getByRole('link', { name: 'Q-DRAFT' }).getAttribute('href'),
    ).toBe('/quotes/Q-DRAFT/edit');
    expect(within(draft).getAllByRole('link')).toHaveLength(1);
    // 주문 기한 · 금액 칸이 비어 있다(파일 이름 칸은 품목 칸으로 합쳤다, QA 113)
    expect(within(draft).getAllByText('없음')).toHaveLength(2);
    expect(draft.textContent).not.toContain('번째');

    // 할 일이 없는 견적(검토 중 · 주문 완료)은 버튼 없이 견적번호로만 연다
    const review = rowOf(table, 'Q-REVIEW');
    expect(review.textContent).toContain('검토 후 확정');
    expect(within(review).getAllByRole('link')).toHaveLength(1);

    const expired = rowOf(table, 'Q-EXPIRED');
    expect(expired.textContent).toContain('2026-10-15');
    expect(expired.textContent).not.toContain('준비 중');
    // 기간이 지난 견적에도 '새 견적 받기' 버튼을 두지 않는다 (QA 후속 2026-11-13)
    expect(within(expired).getAllByRole('link')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('새 견적 받기');
    // 누르는 버튼은 버릴 수 있는 견적(주문 가능 · 작성 중 · 만료)의 휴지통뿐이다. 검토 중 · 주문함은 없다 (docs/ui-rules.md 2.17)
    expect(
      within(table)
        .queryAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Q-QUOTED 삭제', 'Q-DRAFT 삭제', 'Q-EXPIRED 삭제']);

    // 끝난 견적(주문 완료 · 만료)은 줄 전체를 흐리게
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
    // 휴대폰 카드도 주문번호를 보이고 카드 전체가 주문으로 연다. 품목은 번호 아래 한 줄
    const doneCard = within(
      screen.getByRole('list', { name: '견적 목록' }),
    ).getAllByRole('listitem')[4];
    expect(doneCard.textContent).toContain('품목 3건');
    expect(doneCard.textContent).toContain('2026-10-12');
    expect(doneCard.textContent).not.toContain('번째');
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
    // 서버가 아직 주문 가능으로 줘도 화면이 만료로 보이면 버릴 수 있다
    expect(
      within(row).getByRole('button', { name: 'Q-OLD 삭제' }),
    ).toBeTruthy();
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
    expect(select.textContent).toBe('주문 가능');
    expect(optionNames(select)).toEqual([
      '전체',
      ...QUOTE_STATUSES.map((status) => quoteStatusDisplay(status).label),
    ]);
    chooseOption(select, '견적 불가');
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
    // 설명 줄 없이 제목과 견적 받기만 (S15P31D110-380)
    expect(screen.queryByText(/자동 견적을 받아요/)).toBeNull();
    expect(
      screen.getByRole('link', { name: '견적 받기' }).getAttribute('href'),
    ).toBe('/quote/new');
    // 머리에 버튼이 없어 견적 받기 주 버튼은 빈 상태 카드 하나 (docs/screens.md 5장 26번)
    expect(document.body.querySelectorAll('a[href="/quote/new"]')).toHaveLength(
      1,
    );
    // 하나도 없으면 쓸 데 없는 조회 조건은 숨긴다
    expect(screen.queryByRole('search', { name: '견적 조회 조건' })).toBeNull();
  });

  it('조건에 맞는 견적이 없으면 고른 상태를 다시 보이고 조회 조건은 남긴다', async () => {
    navigation.search = 'status=REJECTED';
    backend([]);
    render(<QuoteHistory />);

    expect(await screen.findByText('조건에 맞는 견적이 없어요')).toBeTruthy();
    const notice = screen.getByRole('heading', {
      level: 2,
      name: '조건에 맞는 견적이 없어요',
    }).parentElement;
    expect(notice?.textContent).toContain('견적 불가');
    expect(screen.getByRole('search', { name: '견적 조회 조건' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '전체 보기' }).getAttribute('href'),
    ).toBe('/quotes');
  });
});

describe('QuoteHistory 견적 버리기 (S15P31D110-300)', () => {
  const draft = (quoteNo: string) =>
    quote(quoteNo, {
      status: 'DRAFT',
      revisionNo: null,
      totalWithVat: null,
      expiresAt: null,
      itemsCount: 2,
      createdAt: '2026-11-08T07:30:00Z',
    });

  // 견적 목록을 들고 있다가 DELETE 응답(respond)대로 빼고, 다시 부르면 남은 목록을 준다
  function discardBackend(
    respond: () => Response | Promise<Response>,
    items = [draft('Q-DRAFT'), draft('Q-NEXT'), quote('Q-QUOTED')],
  ) {
    let shown = items;
    return fakeBackend({
      'GET /api/v1/quotes': (call) => {
        const status = new URL(call.path, 'https://x').searchParams.get(
          'status',
        );
        const found = status
          ? shown.filter((item) => item.status === status)
          : shown;
        return json(200, {
          items: found,
          page: 1,
          size: 20,
          total: found.length,
        });
      },
      'GET /api/v1/orders': () =>
        json(200, { items: [], page: 1, size: 1, total: 0 }),
      'DELETE /api/v1/quotes/Q-DRAFT': async () => {
        const response = await respond();
        if (response.status === 204 || response.status === 404) {
          shown = shown.filter((item) => item.quoteNo !== 'Q-DRAFT');
        }
        if (response.status === 409) {
          shown = shown.map((item) =>
            item.quoteNo === 'Q-DRAFT'
              ? { ...item, status: 'IN_REVIEW' as const }
              : item,
          );
        }
        return response;
      },
    });
  }

  const noContent = () => new Response(null, { status: 204 });
  const openDiscard = async () => {
    const table = await screen.findByRole('table', { name: '견적 목록' });
    const trash = within(table).getByRole('button', {
      name: 'Q-DRAFT 삭제',
    });
    trash.focus();
    fireEvent.click(trash);
    return { trash, dialog: await screen.findByRole('dialog') };
  };
  const focusedQuoteLink = () =>
    (document.activeElement as HTMLElement | null)?.dataset.quoteLink;
  const sizeOneCalls = (calls: BackendCall[]) =>
    calls.filter((call) => call.path.endsWith('/quotes?size=1')).length;

  it('작성 중 · 주문 가능 견적에 휴지통이 있고, 누르면 취소에 포커스를 둔 확인 창이 열린다', async () => {
    discardBackend(noContent);
    render(<QuoteHistory />);
    const table = await screen.findByRole('table', { name: '견적 목록' });

    expect(
      within(rowOf(table, 'Q-QUOTED')).getByRole('button', {
        name: 'Q-QUOTED 삭제',
      }),
    ).toBeTruthy();
    // 휴대폰 카드에도 같은 휴지통이 있다
    expect(
      within(screen.getByRole('list', { name: '견적 목록' })).getAllByRole(
        'button',
        { name: /삭제$/ },
      ),
    ).toHaveLength(3);

    const { dialog } = await openDiscard();
    expect(within(dialog).getByText('견적을 삭제할까요?')).toBeTruthy();
    // 설명 문장 없이 어느 견적인지만 보인다 (S15P31D110-380)
    expect(dialog.textContent).not.toContain('되돌릴 수 없어요');
    expect(dialog.textContent).toContain('Q-DRAFT');
    expect(dialog.textContent).toContain('파일 2개 · 2026-11-08');
    expect(document.activeElement?.textContent).toBe('취소');
    // 확인 창은 글자 버튼. 되돌릴 수 없는 일이라 삭제하기만 빨간 글자 (docs/ui-rules.md 2.11 · 2.12)
    expect(
      within(dialog).getByRole('button', { name: '삭제하기' }).dataset.variant,
    ).toBe('quiet-danger');
    expect(
      within(dialog).getByRole('button', { name: '취소' }).dataset.variant,
    ).toBe('quiet');
  });

  it('취소하면 누른 휴지통으로 돌아간다', async () => {
    const calls = discardBackend(noContent);
    render(<QuoteHistory />);
    const { trash, dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trash));
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-DRAFT')).toBe(0);
  });

  it('버리면 목록 · 건수를 다시 불러오고, 그 자리에 온 견적번호로 포커스를 옮긴다', async () => {
    const calls = discardBackend(noContent);
    render(<QuoteHistory />);
    expect(await screen.findByRole('link', { name: '견적 (3)' })).toBeTruthy();
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-DRAFT')).toBe(1);
    expect(listCalls(calls)).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Q-DRAFT' })).toBeNull();
    expect(screen.getByRole('link', { name: '견적 (2)' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('견적을 버렸어요');
    await waitFor(() => expect(focusedQuoteLink()).toBe('Q-NEXT'));
  });

  it('이미 없는 견적(404)도 버린 것으로 보고 목록을 맞춘다', async () => {
    const calls = discardBackend(() => apiError(404, 'NOT_FOUND'));
    render(<QuoteHistory />);
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(listCalls(calls)).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Q-DRAFT' })).toBeNull();
  });

  it('그사이 검토 중이 된 견적(409)은 목록을 맞춘 뒤 창 안에 알리고 삭제하기를 잠근다. 닫으면 그 견적번호로', async () => {
    const calls = discardBackend(() => apiError(409, 'QUOTE_NOT_EDITABLE'));
    render(<QuoteHistory />);
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('견적 상태가 바뀌었어요');
    expect(alert.textContent).toContain(
      '검토 중이거나 주문한 견적은 삭제할 수 없어요.',
    );
    expect(
      within(alert)
        .getByRole('link', { name: '견적서 보기' })
        .getAttribute('href'),
    ).toBe('/quotes/Q-DRAFT');
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '삭제하기',
    });
    expect(confirm.disabled).toBe(true);
    // 잠긴 버리기에서 잃은 포커스는 닫기로
    const close = within(dialog).getByRole('button', { name: '닫기' });
    await waitFor(() => expect(document.activeElement).toBe(close));
    // 뒤 목록은 이미 바뀐 상태(검토 중)로 맞췄다 (창이 열려 있어 뒤 화면은 읽기에서 숨겨져 있다)
    expect(listCalls(calls)).toHaveLength(2);
    const table = screen.getByRole('table', {
      name: '견적 목록',
      hidden: true,
    });
    const row = within(table)
      .getByRole('link', { name: 'Q-DRAFT', hidden: true })
      .closest('tr');
    expect(row?.textContent).toContain('검토 중');
    expect(
      within(table).queryByRole('button', {
        name: 'Q-DRAFT 삭제',
        hidden: true,
      }),
    ).toBeNull();

    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(focusedQuoteLink()).toBe('Q-DRAFT'));
  });

  it('연결이 끊기면 창 안 빨간 문구로 알리고, 버리기를 다시 누를 수 있다', async () => {
    let fail = true;
    const calls = discardBackend(() => {
      if (fail) throw new TypeError('Failed to fetch');
      return noContent();
    });
    render(<QuoteHistory />);
    const { dialog } = await openDiscard();
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '삭제하기',
    });
    confirm.focus();

    fireEvent.click(confirm);

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(
      '삭제하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(confirm.disabled).toBe(false);
    // 처리 중에 꺼졌던 버리기로 포커스가 돌아온다 (docs/ui-rules.md 10.2)
    await waitFor(() => expect(document.activeElement).toBe(confirm));
    expect(listCalls(calls)).toHaveLength(1);

    fail = false;
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-DRAFT')).toBe(2);
  });

  it('버리는 동안에는 창을 닫지 않는다', async () => {
    let finish = () => {};
    discardBackend(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(noContent());
        }),
    );
    render(<QuoteHistory />);
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));
    await within(dialog).findByText('삭제하는 중');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: '취소' })
        .disabled,
    ).toBe(true);

    finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('조건을 건 목록에서 버리면 탭 건수를 다시 부른다', async () => {
    navigation.search = 'status=DRAFT';
    const calls = discardBackend(noContent);
    render(<QuoteHistory />);
    await screen.findByRole('link', { name: '견적 (3)' });
    const before = sizeOneCalls(calls);
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await screen.findByRole('link', { name: '견적 (2)' });
    expect(sizeOneCalls(calls)).toBe(before + 1);
  });

  it('마지막 견적을 버리면 빈 안내의 견적 받기로 포커스를 옮긴다', async () => {
    discardBackend(noContent, [draft('Q-DRAFT')]);
    render(<QuoteHistory />);
    const { dialog } = await openDiscard();

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await screen.findByText('아직 받은 견적이 없어요');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('link', { name: '견적 받기' }),
      ),
    );
  });
});

describe('QuoteHistory 주문 가능 · 만료 · 견적 불가 견적 버리기', () => {
  const ended = [
    quote('Q-QUOTED'),
    quote('Q-EXPIRED', {
      status: 'EXPIRED',
      expiresAt: '2026-10-15T05:30:00Z',
    }),
    quote('Q-REJECTED', {
      status: 'REJECTED',
      totalWithVat: null,
      expiresAt: null,
    }),
    quote('Q-REVIEW', { status: 'IN_REVIEW', totalWithVat: null }),
    quote('Q-DONE', { status: 'ACCEPTED', orderNo: 'ORD-261020-0003' }),
  ];

  it('검토 중 · 주문한 견적만 빼고 표 · 휴대폰 카드에 휴지통을 둔다', async () => {
    backend(ended);
    render(<QuoteHistory />);
    const table = await screen.findByRole('table', { name: '견적 목록' });
    const trashes = (root: HTMLElement) =>
      within(root)
        .queryAllByRole('button', { name: /삭제$/ })
        .map((button) => button.getAttribute('aria-label'));

    const expected = ['Q-QUOTED 삭제', 'Q-EXPIRED 삭제', 'Q-REJECTED 삭제'];
    expect(trashes(table)).toEqual(expected);
    expect(trashes(screen.getByRole('list', { name: '견적 목록' }))).toEqual(
      expected,
    );
    // 견적 불가 줄도 휴지통만 둔다
    const rejected = rowOf(table, 'Q-REJECTED');
    expect(within(rejected).queryAllByRole('link')).toHaveLength(1);
  });

  it('주문 가능 견적을 버리면 확인 창에 금액을 함께 보이고, 지운 뒤 목록을 다시 부른다', async () => {
    let shown = ended;
    const calls = fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, { items: shown, page: 1, size: 20, total: shown.length }),
      'GET /api/v1/orders': () =>
        json(200, { items: [], page: 1, size: 1, total: 0 }),
      'DELETE /api/v1/quotes/Q-QUOTED': () => {
        shown = shown.filter((item) => item.quoteNo !== 'Q-QUOTED');
        return new Response(null, { status: 204 });
      },
    });
    render(<QuoteHistory />);
    const table = await screen.findByRole('table', { name: '견적 목록' });

    fireEvent.click(
      within(table).getByRole('button', { name: 'Q-QUOTED 삭제' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('파일 3개 · 57,970원 · 2026-10-12');
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-QUOTED')).toBe(1);
    expect(screen.queryByRole('link', { name: 'Q-QUOTED' })).toBeNull();
  });
});

describe('DiscardQuoteDialog 다시 열기 (S15P31D110-300)', () => {
  it('실패한 뒤 닫고 같은 견적으로 다시 열면 실패 문구 없이 처음 상태다', async () => {
    fakeBackend({
      'GET /api/v1/quotes': () =>
        json(200, {
          items: [
            quote('Q-DRAFT', {
              status: 'DRAFT',
              revisionNo: null,
              totalWithVat: null,
              expiresAt: null,
            }),
          ],
          page: 1,
          size: 20,
          total: 1,
        }),
      'GET /api/v1/orders': () =>
        json(200, { items: [], page: 1, size: 1, total: 0 }),
      'DELETE /api/v1/quotes/Q-DRAFT': () => apiError(500, 'INTERNAL_ERROR'),
    });
    render(<QuoteHistory />);
    const table = await screen.findByRole('table', { name: '견적 목록' });
    const trash = within(table).getByRole('button', {
      name: 'Q-DRAFT 삭제',
    });

    fireEvent.click(trash);
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제하기' }));
    await within(dialog).findByRole('alert');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(trash);
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });
});

it('파일 이름이 없고 품목 수(itemsCount)가 빠져 오면 품목 칸에 —를 보인다 (S15P31D110-310)', async () => {
  const broken: QuoteListItem = quote('Q-NOCOUNT');
  Reflect.deleteProperty(broken, 'itemsCount');
  backend([broken]);
  render(<QuoteHistory />);
  const table = await screen.findByRole('table', { name: '견적 목록' });
  const row = rowOf(table, 'Q-NOCOUNT');
  const card = within(
    screen.getByRole('list', { name: '견적 목록' }),
  ).getAllByRole('listitem')[0];
  // 표 줄에는 칸 이름이 없어 '품목' 글이 나오면 품목 칸이 '—' 대신 품목 요약으로 그려진 것이다
  expect(row.textContent).toContain('—');
  expect(row.textContent).not.toContain('품목');
  // 휴대폰 카드는 칸 이름 '품목' 바로 뒤에 값이 온다
  expect(card.textContent).toContain('품목 —없음');
});

it('여러 파일이면 표 · 휴대폰 카드 모두 첫 파일 이름 외 N건 한 줄로 보인다 (QA 113)', async () => {
  backend([
    quote('Q-FILES', { fileNames: ['bracket.stl', 'housing.obj', null] }),
  ]);
  render(<QuoteHistory />);
  const table = await screen.findByRole('table', { name: '견적 목록' });
  const row = rowOf(table, 'Q-FILES');
  // 이름을 이어 붙여 가운데를 줄이면 가운데 파일 이름이 '…'으로 사라졌다
  expect(row.textContent).toContain('bracket.stl');
  expect(within(row).getByText('외 2건')).toBeTruthy();
  expect(row.textContent).not.toContain('housing.obj');
  const card = within(
    screen.getByRole('list', { name: '견적 목록' }),
  ).getAllByRole('listitem')[0];
  expect(card.textContent).toContain('bracket.stl');
  expect(within(card).getByText('외 2건')).toBeTruthy();
});
