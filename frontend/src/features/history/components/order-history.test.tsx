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
  chooseOption,
  fillSelectDom,
  optionNames,
} from '@/components/ui/test-select';
import type { OrderSummary } from '@/features/orders/api/order-list-api';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import { OrderHistory } from './order-history';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

function order(
  orderNo: string,
  patch: Partial<OrderSummary> = {},
): OrderSummary {
  return {
    orderNo,
    status: 'PRINTING',
    paymentStatus: 'PAID',
    paymentDueDate: '2026-10-23',
    paymentOverdue: false,
    chargeAmount: 668470,
    currency: 'KRW',
    itemsCount: 3,
    requestedDueDate: null,
    remakeCount: 0,
    createdAt: '2026-10-20T05:05:00Z',
    firstFileName: 'bracket.stl',
    totalQuantity: 3,
    expectedDueDate: '2026-10-27',
    shippedAt: null,
    ...patch,
  };
}

const page = (items: OrderSummary[], total = items.length) => ({
  items,
  page: 1,
  size: 20,
  total,
});

/** 목록(size=20)과 탭 건수(size=1)를 돌려주는 가짜 백엔드 */
function backend(list: (call: BackendCall) => Response) {
  return fakeBackend({
    'GET /api/v1/orders': (call) =>
      /[?&]size=1(&|$)/.test(call.path) ? json(200, page([], 27)) : list(call),
    'GET /api/v1/quotes': () => json(200, { ...page([], 4) }),
  });
}

const listCalls = (calls: BackendCall[]) =>
  calls.filter(
    (call) =>
      call.path.startsWith('/api/v1/orders') && /size=20/.test(call.path),
  );
const countCallPaths = (calls: BackendCall[]) =>
  calls
    .filter((call) => /[?&]size=1(&|$)/.test(call.path))
    .map((call) => call.path);

/** 상태 칸(선택 상자의 열기 칸) */
const statusSelect = () => screen.getByRole('combobox', { name: '상태' });

/** 기간 칸(달력, QA 106)에서 날을 고른다. 그 날이 보이는 달까지 넘긴 뒤 누른다 */
function pickDate(label: string, day: string) {
  fireEvent.click(screen.getByLabelText(label));
  for (
    let step = 0;
    step < 36 && !document.querySelector(`[data-day="${day}"]`);
    step += 1
  ) {
    const shown = document
      .querySelector('[data-day]')!
      .getAttribute('data-day')!;
    fireEvent.click(
      screen.getByRole('button', { name: day < shown ? '이전 달' : '다음 달' }),
    );
  }
  fireEvent.click(document.querySelector(`[data-day="${day}"]`)!);
}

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

describe('OrderHistory', () => {
  it('주문번호 · 상태 · 주문일 · 예상 납기 · 품목 · 금액을 보이고 줄 전체가 07 주문 상세로 간다', async () => {
    backend(() =>
      json(
        200,
        page([
          order('ORD-261020-0003'),
          order('ORD-261008-0002', {
            status: 'CANCELLED',
            paymentStatus: 'UNPAID',
            expectedDueDate: null,
          }),
          order('ORD-261007-0001', {
            status: 'RECEIVED',
            paymentStatus: 'UNPAID',
          }),
          order('ORD-261006-0001', {
            status: 'REJECTED',
            paymentStatus: 'REFUND_REQUESTED',
            expectedDueDate: null,
          }),
        ]),
      ),
    );
    render(<OrderHistory />);

    // 불러오는 동안 늘 있는 상태 영역이 알려 주고, 다 받으면 건수를 알린다
    expect(screen.getByRole('status').textContent).toBe(
      '주문 목록을 불러오는 중이에요',
    );
    const table = await screen.findByRole('table', { name: '주문 목록' });
    expect(screen.getByRole('status').textContent).toBe('주문 4건');
    const [, first, cancelled, unpaid, rejected] =
      within(table).getAllByRole('row');
    // 칸 순서: 번호 · 상태 · 날짜 · 금액, 품목은 금액 앞 (docs/screens.md 5장 26 · 98번)
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      '주문번호',
      '상태',
      '주문일',
      '예상 납기',
      '품목',
      '금액VAT 포함',
      '할 일',
    ]);
    // 목록의 날짜는 날짜만, 품목은 한 줄에 첫 파일 이름 외 N건만 (QA 114)
    expect(first.textContent).toContain('2026-10-20');
    expect(first.textContent).not.toContain('14:05');
    expect(first.textContent).toContain('2026-10-27');
    expect(first.textContent).toContain('bracket.stl');
    expect(within(first).getByText('외 2건')).toBeTruthy();
    expect(first.textContent).not.toContain('3개');
    // 취소 · 반려는 예상 납기가 없다
    expect(within(cancelled).getByText('없음')).toBeTruthy();
    expect(first.textContent).toContain('668,470원');
    expect(first.textContent).toContain('제작 중');
    expect(
      within(first)
        .getByRole('link', { name: 'ORD-261020-0003' })
        .getAttribute('href'),
    ).toBe('/orders/ORD-261020-0003');

    // 주문번호 링크가 줄 전체를 덮는다(휴대폰 카드와 같다). 줄 안 버튼은 링크 위에 둔다
    expect(within(first).getAllByRole('link')).toHaveLength(1);
    expect(first.className).toContain('relative');
    expect(
      within(first).getByRole('link', { name: 'ORD-261020-0003' }).className,
    ).toContain('after:inset-0');
    // 다시 견적 받기는 끝난 주문(취소 · 반려 · 발송)에만. 진행 중 줄에는 할 일이 없다
    expect(within(first).queryAllByRole('button')).toHaveLength(0);
    expect(within(unpaid).queryAllByRole('button')).toHaveLength(0);
    // 입금 전 주문도 입금하기 버튼 없이 줄을 눌러 주문 상세의 입금 계좌로 간다 (QA 115)
    expect(within(unpaid).getAllByRole('link')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('입금하기');
    expect(
      within(cancelled).getByRole('button', {
        name: 'ORD-261008-0002 다시 견적 받기',
      }),
    ).toBeTruthy();
    expect(
      within(rejected).getByRole('button', {
        name: 'ORD-261006-0001 다시 견적 받기',
      }),
    ).toBeTruthy();

    // 주문 상태와 결제를 한 칸에: 색은 그 칸에만 (docs/screens.md 5장 26 · 27번)
    const status = (row: HTMLElement) => {
      const badge = row.querySelector('[data-slot=badge]');
      return [badge?.textContent, badge?.getAttribute('data-tone')];
    };
    expect(status(first)).toEqual(['제작 중', 'plain']);
    expect(status(cancelled)).toEqual(['주문 취소', 'muted']);
    expect(cancelled.textContent).not.toContain('결제 없음');
    expect(status(unpaid)).toEqual(['입금 대기', 'warning']);
    // 취소 · 반려의 환불은 작은 글씨로 따로 두지 않고 한 줄로
    expect(status(rejected)).toEqual(['진행 불가 · 환불 대기', 'danger']);
    for (const row of [first, cancelled, unpaid, rejected]) {
      expect(row.querySelectorAll('[data-slot=badge]')).toHaveLength(1);
    }
    // 끝난 주문(취소)은 줄 전체를 흐리게
    expect(cancelled.className).toContain('text-muted-foreground');
    expect(first.className).not.toContain('text-muted-foreground');

    // 좁은 화면용 카드도 같은 주문을 담는다
    const cards = screen.getByRole('list', { name: '주문 목록' });
    expect(within(cards).getAllByRole('listitem')).toHaveLength(4);
    // 휴대폰 카드에도 입금하기 버튼이 없다 (QA 115)
    expect(
      within(cards).queryAllByRole('link', { name: /입금하기$/ }),
    ).toHaveLength(0);

    // 고객 화면이라 배지는 장식 아이콘 없이 글자만 (docs/screens.md 5장 19번)
    expect(document.body.querySelector('[data-slot=badge] svg')).toBeNull();
    // 머리에 견적 받기 버튼이 없다. 목록이 있으면 고객 메뉴가 맡는다 (5장 26번)
    expect(document.body.querySelector('a[href="/quote/new"]')).toBeNull();
  });

  it('응답 칸이 빠지거나 모르는 상태가 와도 그 줄만 대체로 보이고 목록은 그대로다', async () => {
    const broken = order('ORD-261020-0004', {
      status: 'ORDERED' as OrderSummary['status'],
    });
    Reflect.deleteProperty(broken, 'totalQuantity');
    backend(() => json(200, page([order('ORD-261020-0003'), broken])));
    render(<OrderHistory />);

    const table = await screen.findByRole('table', { name: '주문 목록' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(within(first).getByText('외 2건')).toBeTruthy();
    expect(second.textContent).toContain('ORD-261020-0004');
    expect(within(second).getByText('외 2건')).toBeTruthy();
    expect(second.textContent).toContain('상태 확인 중');
    expect(second.textContent).not.toContain('ORDERED');
    expect(second.textContent).not.toContain('undefined');
  });

  it('발송한 주문은 발송일, 품목이 하나면 파일 이름만, 긴 파일 이름은 뒤를 줄인다', async () => {
    const longName =
      'phone_holder_with_cable_slot_and_magnetic_mount_bracket_rev12.stl';
    backend(() =>
      json(
        200,
        page([
          order('ORD-261102-0002', {
            status: 'SHIPPED',
            itemsCount: 1,
            totalQuantity: 1200,
            firstFileName: 'enclosure_a.stl',
            expectedDueDate: null,
            // 한국 날짜로는 11-07
            shippedAt: '2026-11-06T16:00:00Z',
          }),
          order('ORD-261105-0003', {
            itemsCount: 2,
            totalQuantity: 12,
            firstFileName: longName,
          }),
        ]),
      ),
    );
    render(<OrderHistory />);
    const table = await screen.findByRole('table', { name: '주문 목록' });
    const [, shipped, long] = within(table).getAllByRole('row');
    expect(shipped.textContent).toContain('2026-11-07 발송');
    expect(shipped.textContent).toContain('enclosure_a.stl');
    expect(shipped.textContent).not.toContain('1,200개');
    expect(shipped.textContent).not.toContain('외');

    // 긴 이름은 뒤를 '…'로 줄이고(가운데 줄임 대신, QA 후속 2026-11-13) 외 N건은 늘 보인다.
    // 전체 이름은 마우스 올림(title)으로 보이고 글자는 그대로라 화면 읽기 프로그램이 다 읽는다
    const name = within(long).getByText(longName);
    expect(name.className).toContain('truncate');
    expect(name.getAttribute('title')).toBe(longName);
    expect(within(long).getByText('외 1건')).toBeTruthy();

    // 카드는 칸 이름이 없어 무슨 날인지 함께 쓴다
    const cards = within(
      screen.getByRole('list', { name: '주문 목록' }),
    ).getAllByRole('listitem');
    expect(cards[0].textContent).toContain('2026-10-20 주문 · 2026-11-07 발송');
    expect(cards[1].textContent).toContain(
      '2026-10-20 주문 · 예상 납기 2026-10-27',
    );
    expect(cards[1].textContent).toContain('품목 ');
  });

  it('탭은 조건 없는 전체 건수. 조건 없는 목록이면 그 total을 쓰고 다른 탭만 따로 부른다', async () => {
    const calls = backend(() => json(200, page([order('ORD-1')], 25)));
    render(<OrderHistory />);

    const tabs = screen.getByRole('navigation', { name: '주문 · 견적 이력' });
    await waitFor(() =>
      expect(
        within(tabs).getByRole('link', { name: '주문 (25)' }),
      ).toBeTruthy(),
    );
    expect(
      within(tabs)
        .getByRole('link', { name: '주문 (25)' })
        .getAttribute('aria-current'),
    ).toBe('page');
    await waitFor(() =>
      expect(
        within(tabs)
          .getByRole('link', { name: '견적 (4)' })
          .getAttribute('href'),
      ).toBe('/quotes'),
    );
    expect(countCallPaths(calls)).toEqual(['/api/v1/quotes?size=1']);
  });

  it('조건을 건 목록이면 지금 탭 전체 건수도 따로 부른다', async () => {
    navigation.search = 'status=PRINTING';
    const calls = backend(() => json(200, page([order('ORD-1')], 3)));
    render(<OrderHistory />);

    const tabs = screen.getByRole('navigation', { name: '주문 · 견적 이력' });
    await waitFor(() =>
      expect(
        within(tabs).getByRole('link', { name: '주문 (27)' }),
      ).toBeTruthy(),
    );
    expect(countCallPaths(calls).sort()).toEqual([
      '/api/v1/orders?size=1',
      '/api/v1/quotes?size=1',
    ]);
  });

  it('주소의 조건 · 페이지로 부르고, 상태는 고르면 바로 · 기간 · 검색은 조회하면 1페이지 주소로 간다', async () => {
    navigation.search = 'status=PRINTING&from=2026-10-01&page=2';
    const calls = backend(() => json(200, page([order('ORD-1')], 25)));
    render(<OrderHistory />);

    await screen.findByRole('table', { name: '주문 목록' });
    expect(listCalls(calls)[0].path).toBe(
      '/api/v1/orders?status=PRINTING&from=2026-10-01&page=2&size=20',
    );
    // 폼은 주소의 조건으로 시작한다
    expect(statusSelect().textContent).toBe('제작 중');
    expect(screen.getByLabelText('기간 시작').textContent).toContain(
      '2026. 10. 1. (목)',
    );
    // 페이지 이동 링크는 조건을 그대로 둔다
    expect(screen.getByRole('link', { name: '1' }).getAttribute('href')).toBe(
      '/orders?status=PRINTING&from=2026-10-01',
    );

    chooseOption(statusSelect(), '발송 완료');
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?status=SHIPPED&from=2026-10-01',
    );
    expect(statusSelect().textContent).toBe('발송 완료');

    fireEvent.change(screen.getByLabelText('검색'), {
      target: { value: ' 0003 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?status=SHIPPED&from=2026-10-01&q=0003',
    );
  });

  it('상태의 입금 대기는 결제 전 주문(paymentStatus=UNPAID)을 부른다', async () => {
    navigation.search = 'paymentStatus=UNPAID';
    const calls = backend(() =>
      json(
        200,
        page([order('ORD-1', { status: 'RECEIVED', paymentStatus: 'UNPAID' })]),
      ),
    );
    render(<OrderHistory />);

    await screen.findByRole('table', { name: '주문 목록' });
    expect(listCalls(calls)[0].path).toBe(
      '/api/v1/orders?paymentStatus=UNPAID&page=1&size=20',
    );
    const select = statusSelect();
    expect(select.textContent).toBe('입금 대기');
    // 고객이 할 일이라 전체 다음 맨 앞에 둔다
    expect(optionNames(select).slice(0, 3)).toEqual([
      '전체',
      '입금 대기',
      '주문 접수',
    ]);

    chooseOption(select, '주문 접수');
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?status=RECEIVED',
    );
    chooseOption(select, '입금 대기');
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?paymentStatus=UNPAID',
    );
    // 전체는 조건 없음이다
    chooseOption(select, '전체');
    expect(navigation.router.push).toHaveBeenLastCalledWith('/orders');
  });

  it('상태를 고르면 폼을 다시 만들지 않아 상태 칸에 포커스가 남고, 펼친 조건도 그대로', async () => {
    backend(() => json(200, page([order('ORD-1')])));
    const view = render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });

    const toggle = screen.getByRole('button', { name: /조회 조건/ });
    fireEvent.click(toggle);
    const select = statusSelect();
    // 고르면 목록이 닫히고 상태 칸으로 포커스가 돌아온다
    chooseOption(select, '주문 접수');
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?status=RECEIVED',
    );
    await waitFor(() => expect(document.activeElement).toBe(select));

    navigation.search = 'status=RECEIVED';
    view.rerender(<OrderHistory />);
    expect(statusSelect()).toBe(select);
    expect(document.activeElement).toBe(select);
    expect(select.textContent).toBe('주문 접수');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    // 조회를 누르면 반영하고 다시 접는다
    fireEvent.change(screen.getByLabelText('검색'), {
      target: { value: '0003' },
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/orders?status=RECEIVED&q=0003',
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('주소의 상태가 바뀌면(뒤로 가기 등) 상태 칸도 맞춘다', async () => {
    navigation.search = 'status=SHIPPED';
    backend(() => json(200, page([order('ORD-1')])));
    const view = render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });

    navigation.search = 'paymentStatus=UNPAID';
    view.rerender(<OrderHistory />);
    expect(statusSelect().textContent).toBe('입금 대기');
  });

  it('휴대폰에서는 조회 조건을 접어 두고 지금 조건을 한 줄로 보인다', async () => {
    navigation.search = 'paymentStatus=UNPAID&from=2026-10-01&q=0003';
    backend(() => json(200, page([order('ORD-1')])));
    render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });

    const toggle = screen.getByRole('button', { name: /조회 조건/ });
    // 한쪽만 고른 기간은 '부터' · '까지'로, 검색은 '검색어'를 붙여 기호가 겹치지 않게 한다
    expect(toggle.textContent).toContain(
      '입금 대기 · 2026-10-01부터 · 검색어 0003',
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(
      toggle.getAttribute('aria-controls') ?? '',
    );
    expect(panel?.className).toContain('max-md:hidden');
    // 넓은 화면에서는 늘 펼쳐 두므로 버튼은 휴대폰에서만 보인다
    expect(toggle.className).toContain('md:hidden');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.className).not.toContain('max-md:hidden');
    expect(toggle.textContent).toContain('접기');
  });

  it('기간이 거꾸로인 채 상태를 고르면 조회하지 않고, 목록이 닫힌 뒤 기간 종료로 포커스를 옮긴다', async () => {
    backend(() => json(200, page([order('ORD-1')])));
    render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });

    pickDate('기간 시작', '2026-10-22');
    pickDate('기간 종료', '2026-10-01');
    const to = screen.getByLabelText('기간 종료');
    chooseOption(statusSelect(), '주문 접수');

    expect(navigation.router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(to.getAttribute('aria-invalid')).toBe('true');
    // 목록이 닫히며 상태 칸으로 돌려보내는 포커스보다 오류 칸이 이긴다
    await waitFor(() => expect(document.activeElement).toBe(to));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.activeElement).toBe(to);
    expect(statusSelect().textContent).toBe('주문 접수');

    // 다음에 열고 닫을 때는 다시 상태 칸으로 돌아온다
    const select = statusSelect();
    fireEvent.click(select);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(select));
  });

  it('기간 시작이 종료보다 늦으면 조회하지 않고 기간 종료에 안내를 붙인다', async () => {
    backend(() => json(200, page([order('ORD-1')])));
    render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });

    pickDate('기간 시작', '2026-10-22');
    pickDate('기간 종료', '2026-10-01');
    const to = screen.getByLabelText('기간 종료');
    // 기간 칸은 브라우저 기본 날짜 칸이 아니라 견적 화면과 같은 달력이다 (QA 106)
    expect(to.tagName).toBe('BUTTON');
    expect(to.textContent).toContain('2026. 10. 1. (목)');
    // 포커스가 옮겨지는 순간에 이미 오류가 연결돼 있어야 화면 읽기 프로그램이 함께 읽는다
    let invalidAtFocus: string | null = null;
    to.addEventListener('focus', () => {
      invalidAtFocus = to.getAttribute('aria-invalid');
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(navigation.router.push).not.toHaveBeenCalled();
    expect(to.getAttribute('aria-invalid')).toBe('true');
    const message = document.getElementById(
      to.getAttribute('aria-describedby') ?? '',
    );
    expect(message?.textContent).toBe('기간 종료는 시작일 이후로 골라주세요.');
    expect(document.activeElement).toBe(to);
    expect(invalidAtFocus).toBe('true');
  });

  it('주문이 하나도 없으면 견적 받기를 안내한다', async () => {
    backend(() => json(200, page([])));
    render(<OrderHistory />);

    expect(await screen.findByText('아직 주문한 내역이 없어요')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '견적 받기' }).getAttribute('href'),
    ).toBe('/quote/new');
    // 머리에 버튼이 없어 견적 받기 주 버튼은 빈 상태 카드 하나 (docs/screens.md 5장 26번)
    expect(document.body.querySelectorAll('a[href="/quote/new"]')).toHaveLength(
      1,
    );
    // 안내 제목은 목록 자리의 소제목(h2)이고, 쓸 데 없는 조회 조건은 숨긴다
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: '아직 주문한 내역이 없어요',
      }),
    ).toBeTruthy();
    expect(screen.queryByRole('search', { name: '주문 조회 조건' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('주문 0건');
  });

  it('조건에 맞는 주문이 없으면 건 조건과 전체 보기, 없는 페이지면 첫 페이지로', async () => {
    navigation.search = 'q=zzz&to=2026-10-31';
    backend(() => json(200, page([])));
    const { unmount } = render(<OrderHistory />);
    expect(await screen.findByText('조건에 맞는 주문이 없어요')).toBeTruthy();
    // 무엇으로 찾았는지 다시 보이고, 조건은 그대로 둔다(고치려면 조회 조건에서)
    const notice = screen.getByRole('heading', {
      level: 2,
      name: '조건에 맞는 주문이 없어요',
    }).parentElement;
    expect(notice?.textContent).toContain('2026-10-31까지 · 검색어 zzz');
    expect(screen.getByRole('search', { name: '주문 조회 조건' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '전체 보기' }).getAttribute('href'),
    ).toBe('/orders');
    unmount();
    vi.unstubAllGlobals();

    navigation.search = 'q=1&page=9';
    backend(() => json(200, page([], 25)));
    const second = render(<OrderHistory />);
    expect(await screen.findByText('이 페이지에는 주문이 없어요')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '첫 페이지로' }).getAttribute('href'),
    ).toBe('/orders?q=1');
    second.unmount();
    vi.unstubAllGlobals();

    // 이미 1페이지면 같은 주소로 가는 첫 페이지로를 두지 않는다
    navigation.search = 'q=1';
    backend(() => json(200, page([], 25)));
    render(<OrderHistory />);
    expect(await screen.findByText('조건에 맞는 주문이 없어요')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '첫 페이지로' })).toBeNull();
  });

  it('불러오지 못하면 다시 시도(꽉 찬 파랑)로 같은 조건을 다시 부른다', async () => {
    let fail = true;
    const calls = backend(() =>
      fail
        ? apiError(500, 'INTERNAL_ERROR')
        : json(200, page([order('ORD-1')])),
    );
    render(<OrderHistory />);

    expect((await screen.findByRole('alert')).textContent).toContain(
      '주문 목록을 불러오지 못했어요',
    );
    const retry = screen.getByRole('button', { name: '다시 시도' });
    // 할 일이 다시 시도 하나뿐인 화면 전체 실패라 꽉 찬 파랑이다 (docs/ui-rules.md 2.1 · 2.3)
    expect(retry.dataset.variant).toBe('primary');
    fail = false;
    fireEvent.click(retry);

    await screen.findByRole('table', { name: '주문 목록' });
    expect(listCalls(calls)).toHaveLength(2);
  });

  it('입금 대기 주문은 상태 아래(카드는 옆)에 입금 기한, 지나면 빨간 기한 지남', async () => {
    backend(() =>
      json(
        200,
        page([
          {
            ...order('ORD-261108-0004', {
              status: 'RECEIVED',
              paymentStatus: 'UNPAID',
            }),
            paymentDueDate: '2026-11-13',
            paymentOverdue: false,
          } as OrderSummary,
          {
            ...order('ORD-261105-0006', {
              status: 'RECEIVED',
              paymentStatus: 'UNPAID',
            }),
            paymentDueDate: '2026-11-10',
            paymentOverdue: true,
          } as OrderSummary,
          // 입금한 주문은 기한을 보이지 않는다
          {
            ...order('ORD-261020-0003'),
            paymentDueDate: '2026-10-23',
            paymentOverdue: false,
          } as OrderSummary,
        ]),
      ),
    );
    render(<OrderHistory />);
    const table = await screen.findByRole('table', { name: '주문 목록' });
    const [, due, overdue, paid] = within(table).getAllByRole('row');
    const statusCell = (row: HTMLElement) =>
      within(row).getAllByRole('cell')[0];
    expect(statusCell(due).textContent).toBe(
      '입금 대기입금 기한 11월 13일까지',
    );
    const late = within(statusCell(overdue)).getByText('11월 10일 기한 지남');
    expect(late.parentElement?.className).toContain('text-danger');
    expect(statusCell(overdue).textContent).toContain(
      '입금 기한 지남 · 11월 10일',
    );
    expect(paid.textContent).not.toContain('까지');
    // 예상 납기 칸은 그대로
    expect(due.textContent).toContain('2026-10-27');

    const cards = within(
      screen.getByRole('list', { name: '주문 목록' }),
    ).getAllByRole('listitem');
    expect(cards[0].textContent).toContain('11월 13일까지 입금');
    expect(cards[1].textContent).toContain('입금 기한 지남 · 11월 10일');
    expect(cards[2].textContent).not.toContain('입금 기한');
  });

  it('조건을 건 목록은 위에 건수 · 조건과 조건 지우기를 둔다', async () => {
    navigation.search = 'q=drone';
    backend(() => json(200, page([order('ORD-261027-0004')])));
    const { unmount } = render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });
    const clear = screen.getByRole('link', { name: '조건 지우기' });
    expect(clear.getAttribute('href')).toBe('/orders');
    expect(clear.parentElement?.textContent).toContain(
      '1건 · 조건 검색어 drone',
    );
    unmount();

    // 조건이 없으면 두지 않는다
    navigation.search = '';
    render(<OrderHistory />);
    await screen.findByRole('table', { name: '주문 목록' });
    expect(screen.queryByRole('link', { name: '조건 지우기' })).toBeNull();
  });

  describe('다시 견적 받기', () => {
    const REORDER = 'POST /api/v1/orders/ORD-261008-0002/reorder';
    const cancelled = order('ORD-261008-0002', {
      status: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      expectedDueDate: null,
    });

    async function openDialog() {
      const table = await screen.findByRole('table', { name: '주문 목록' });
      fireEvent.click(
        within(table).getByRole('button', {
          name: 'ORD-261008-0002 다시 견적 받기',
        }),
      );
      return screen.findByRole('dialog', { name: '다시 견적 받을까요?' });
    }

    it('창에서 희망 수령일을 다시 고르면 새 견적에 그 날을 넣는다 (QA 106)', async () => {
      const calls = fakeBackend({
        'GET /api/v1/orders': (call) =>
          /[?&]size=1(&|$)/.test(call.path)
            ? json(200, page([], 1))
            : json(200, page([cancelled])),
        'GET /api/v1/quotes': () => json(200, page([], 0)),
        [REORDER]: () => json(201, { quoteNo: 'Q-261110-0011' }),
        'PATCH /api/v1/quotes/Q-261110-0011': () => json(200, {}),
      });
      render(<OrderHistory />);
      const dialog = within(await openDialog());
      fireEvent.click(dialog.getByLabelText('희망 수령일'));
      fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
      const day =
        document.querySelectorAll<HTMLButtonElement>('[data-day]')[14];
      const picked = day.getAttribute('data-day');
      fireEvent.click(day);
      fireEvent.click(dialog.getByRole('button', { name: '새 견적 만들기' }));

      await waitFor(() =>
        expect(navigation.router.push).toHaveBeenCalledWith(
          '/quotes/Q-261110-0011/edit',
        ),
      );
      expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        requestedDueDate: picked,
      });
    });

    it('확인하면 모든 품목으로(본문 없이) 새 견적을 만들고 그 제작 조건으로 간다', async () => {
      const calls = fakeBackend({
        'GET /api/v1/orders': (call) =>
          /[?&]size=1(&|$)/.test(call.path)
            ? json(200, page([], 1))
            : json(200, page([cancelled])),
        'GET /api/v1/quotes': () => json(200, page([], 0)),
        [REORDER]: () => json(201, { quoteNo: 'Q-261110-0011' }),
      });
      render(<OrderHistory />);
      const dialog = await openDialog();
      // 견적이 서버에 생기므로 바로 만들지 않고 묻는다
      expect(calls.some((call) => call.path.endsWith('/reorder'))).toBe(false);
      expect(dialog.textContent).toContain('ORD-261008-0002의 파일');

      fireEvent.click(
        within(dialog).getByRole('button', { name: '새 견적 만들기' }),
      );
      await waitFor(() =>
        expect(navigation.router.push).toHaveBeenCalledWith(
          '/quotes/Q-261110-0011/edit',
        ),
      );
      const sent = calls.filter((call) => call.path.endsWith('/reorder'));
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toBeUndefined();
    });

    it('쓸 수 없는 파일이 있으면 주 버튼이 주문 상세로 바뀌어 같은 실패를 되풀이하지 않는다', async () => {
      fakeBackend({
        'GET /api/v1/orders': (call) =>
          /[?&]size=1(&|$)/.test(call.path)
            ? json(200, page([], 1))
            : json(200, page([cancelled])),
        'GET /api/v1/quotes': () => json(200, page([], 0)),
        [REORDER]: () =>
          apiError(410, 'FILE_DELETED', { itemNo: 'ORD-261008-0002-01' }),
      });
      render(<OrderHistory />);
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole('button', { name: '새 견적 만들기' }),
      );

      const alert = await within(dialog).findByRole('alert');
      expect(alert.textContent).toContain('사용할 수 없는 파일이 있어요');
      expect(within(alert).queryByRole('link')).toBeNull();
      expect(navigation.router.push).not.toHaveBeenCalled();
      // 같은 파일로 다시 보내면 또 실패해 주 버튼은 품목을 고를 수 있는 주문 상세로 간다 (S15P31D110-351)
      expect(
        within(dialog).queryByRole('button', { name: '새 견적 만들기' }),
      ).toBeNull();
      const detail = within(dialog).getByRole('link', {
        name: '주문 상세에서 고르기',
      });
      expect(detail.getAttribute('href')).toBe('/orders/ORD-261008-0002');
      // 확인 창의 할 일은 파란 글자 버튼 (docs/ui-rules.md 2.11, S15P31D110-380)
      expect(detail.className).toContain('text-primary');
      expect(detail.className).not.toContain('bg-primary');
      // 누른 버튼이 사라져 포커스는 새 주 버튼으로
      expect(document.activeElement).toBe(detail);
      // 창을 다시 열면 처음처럼 새 견적 만들기
      fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const again = await openDialog();
      expect(
        within(again).getByRole('button', { name: '새 견적 만들기' }),
      ).toBeTruthy();
    });
  });
});
