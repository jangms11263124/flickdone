// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { expectNoAxeViolations } from '@/lib/test-axe';
import { CATALOG, orderDetail, orderPayment } from '../utils/test-order';
import { OrderDetail } from './order-detail';

const { saveFile } = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock('@/lib/save-file', () => ({ saveFile }));

const navigation = vi.hoisted(() => ({
  orderNo: 'ORD-261020-0003',
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

type Routes = Parameters<typeof fakeBackend>[0];

const ORDER_NO = 'ORD-261020-0003';
const BASE = `GET /api/v1/orders/${ORDER_NO}`;

const events = [
  statusEvent(1, { actorType: 'CUSTOMER' }),
  statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
  statusEvent(3, { fromStatus: 'REVIEWING', toStatus: 'QUEUED' }),
  statusEvent(4, { fromStatus: 'QUEUED', toStatus: 'PRINTING' }),
];
const eventsBody = (items = events) =>
  json(200, { items, page: 1, size: 100, total: items.length });
const paymentsBody = (items = [orderPayment()]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

function backend(routes: Routes = {}, order = orderDetail()) {
  return fakeBackend({
    [BASE]: () => json(200, order),
    [`${BASE}/status-events`]: () => eventsBody(),
    [`${BASE}/payments`]: () => paymentsBody(),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    ...routes,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  setAccessToken('test-token');
  navigation.orderNo = ORDER_NO;
  navigation.search = '';
  navigation.push.mockClear();
  navigation.replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// 07 제목은 지금 상황을 고객의 말로('제작하고 있어요'). 상태 코드는 data-status에 있다
const loaded = async () => {
  await waitFor(() =>
    expect(document.querySelector('h1[data-status]')).not.toBeNull(),
  );
  return screen.getByRole('heading', { level: 1 });
};
/** 다른 탭에 갔다가 5초 넘게 지난 뒤 돌아온다 (조용한 재조회) */
const returnToTab = async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
};
const card = (name: string | RegExp) => screen.getByRole('region', { name });
const text = (element: HTMLElement) => element.textContent;

describe('07 주문 품목 다시 견적', () => {
  const POST_REQUOTE = `POST /api/v1/orders/${ORDER_NO}/reorder`;

  async function openRequote() {
    fireEvent.click(
      await screen.findByRole('button', { name: '다시 견적 받기' }),
    );
    return within(
      await screen.findByRole('dialog', { name: '다시 견적 받기' }),
    );
  }

  it('취소 주문에서도 선택한 품목만 한 번 보내고 새 견적 편집 화면으로 이동한다', async () => {
    const response = deferred<Response>();
    const calls = backend(
      { [POST_REQUOTE]: () => response.promise },
      orderDetail({ status: 'CANCELLED' }),
    );
    render(<OrderDetail />);
    const itemCard = await screen.findByRole('region', { name: '품목 2개' });
    expect(itemCard.lastElementChild).toBe(
      within(itemCard).getByRole('button', { name: '다시 견적 받기' }),
    );
    const dialog = await openRequote();
    const first = dialog.getByRole('checkbox', { name: /bracket_v3.stl/ });
    const second = dialog.getByRole('checkbox', { name: /cover_plate.stl/ });
    const submit = dialog.getByRole('button', { name: '새 견적 만들기' });
    await expectNoAxeViolations();

    fireEvent.click(first);
    fireEvent.click(second);
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(second);
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(countCalls(calls, POST_REQUOTE)).toBe(1));
    expect(calls.find(({ path }) => path.endsWith('/reorder'))?.body).toEqual({
      itemNos: [`${ORDER_NO}-02`],
    });
    await act(async () => response.resolve(json(201, { quoteNo: 'Q-NEW' })));
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(
      '/quotes/Q-NEW/edit',
    );
  });

  it('삭제된 파일을 안내하고 품목을 빼면 다시 요청할 수 있다', async () => {
    const calls = backend({
      [POST_REQUOTE]: ({ body }) =>
        (body as { itemNos: string[] }).itemNos.includes(`${ORDER_NO}-01`)
          ? apiError(410, 'FILE_DELETED', { itemNo: `${ORDER_NO}-01` })
          : json(201, { quoteNo: 'Q-NEW' }),
    });
    render(<OrderDetail />);
    const dialog = await openRequote();
    const submit = () => dialog.getByRole('button', { name: '새 견적 만들기' });
    fireEvent.click(submit());
    expect((await dialog.findByRole('alert')).textContent).toContain(
      'bracket_v3.stl',
    );
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('checkbox', { name: /bracket_v3.stl/ }));
    fireEvent.click(submit());
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());
    expect(countCalls(calls, POST_REQUOTE)).toBe(2);
  });

  it('연결이 끊기면 내 견적에서 생성 여부를 확인할 수 있게 한다', async () => {
    const calls = backend({
      [POST_REQUOTE]: () => Promise.reject(new TypeError('연결 끊김')),
    });
    render(<OrderDetail />);
    const dialog = await openRequote();
    fireEvent.click(dialog.getByRole('button', { name: '새 견적 만들기' }));
    const alert = await dialog.findByRole('alert');
    expect(
      within(alert).getByRole('link', { name: '내 견적' }).getAttribute('href'),
    ).toBe('/quotes');
    expect(countCalls(calls, POST_REQUOTE)).toBe(1);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it.each([
    [
      429,
      'RATE_LIMITED',
      { reason: 'DAILY_QUOTE_LIMIT' },
      '오늘 만들 수 있는 견적 수',
    ],
    [403, 'FORBIDDEN', {}, '이 주문에서 다시 견적을 받을 수 없어요'],
  ] as const)(
    '실패 %i를 알리고 편집 화면으로 이동하지 않는다',
    async (status, code, details, message) => {
      backend({ [POST_REQUOTE]: () => apiError(status, code, details) });
      render(<OrderDetail />);
      const dialog = await openRequote();
      fireEvent.click(dialog.getByRole('button', { name: '새 견적 만들기' }));
      expect((await dialog.findByRole('alert')).textContent).toContain(message);
      expect(navigation.push).not.toHaveBeenCalled();
    },
  );
});

describe('07 고객 주문 취소', () => {
  const POST_CANCEL = `POST /api/v1/orders/${ORDER_NO}/status-events`;
  const opener = () => screen.getByRole('button', { name: '주문 취소' });
  const openDialog = async () => {
    await loaded();
    opener().focus();
    fireEvent.click(opener());
    return screen.findByRole('dialog', { name: '주문을 취소할까요?' });
  };
  const confirm = (dialog: HTMLElement) =>
    within(dialog).getByRole('button', { name: '주문 취소하기' });
  const cancellation = {
    seq: 2,
    fromStatus: 'RECEIVED',
    toStatus: 'CANCELLED',
    applied: true,
    recordedAt: '2026-10-20T02:00:00Z',
  };

  it.each([
    {
      from: 'RECEIVED',
      payment: 'UNPAID',
      nextPayment: 'UNPAID',
      label: '결제 전이라 낼 돈은 없어요',
    },
    {
      from: 'REVIEWING',
      payment: 'PAID',
      nextPayment: 'REFUND_REQUESTED',
      label: '1,821,160원을 환불하고 있어요',
    },
  ] as const)(
    '$from에서 취소하면 상태·이력·결제 세 가지를 새로 받는다',
    async ({ from, payment, nextPayment, label }) => {
      const before = orderDetail({
        status: from,
        paymentStatus: payment,
        printingStartedAt: null,
      });
      const after = {
        ...before,
        status: 'CANCELLED' as const,
        paymentStatus: nextPayment,
      };
      const pending = deferred<Response>();
      const updatedDetail = deferred<Response>();
      let applied = false;
      const history = [statusEvent(1, { actorType: 'CUSTOMER' })];
      const calls = backend({
        [BASE]: () => (applied ? updatedDetail.promise : json(200, before)),
        [`${BASE}/status-events`]: () =>
          eventsBody(
            applied
              ? [
                  ...history,
                  statusEvent(2, {
                    fromStatus: from,
                    toStatus: 'CANCELLED',
                    actorType: 'CUSTOMER',
                  }),
                ]
              : history,
          ),
        [`${BASE}/payments`]: () =>
          paymentsBody(payment === 'PAID' ? [orderPayment()] : []),
        [POST_CANCEL]: () => pending.promise,
      });
      render(<OrderDetail />);
      const dialog = await openDialog();
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: '돌아가기' }),
      );
      expect(dialog.textContent?.includes('취소 후 환불 대기')).toBe(
        payment === 'PAID',
      );
      const button = confirm(dialog);
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(countCalls(calls, POST_CANCEL)).toBe(1);
      const request = calls.find((call) => call.method === 'POST')!;
      expect(request.body).toEqual({ toStatus: 'CANCELLED' });
      expect(request.headers.get('Idempotency-Key')).toBeTruthy();
      expect(
        within(dialog).getByRole('button', { name: '취소하는 중' }),
      ).toHaveProperty('disabled', true);

      applied = true;
      await act(async () =>
        pending.resolve(json(201, { ...cancellation, fromStatus: from })),
      );
      await screen.findByText('주문을 취소했어요.');
      expect(screen.queryByRole('button', { name: '주문 취소' })).toBeNull();
      expect(screen.queryByText(/입금해주세요/)).toBeNull();
      expect(screen.getByText('결제 상태 확인 중')).toBeTruthy();

      await act(async () => updatedDetail.resolve(json(200, after)));
      await screen.findByText(label);
      expect(screen.getByText('주문을 취소했어요.')).toBeTruthy();
      expect(countCalls(calls, BASE)).toBe(2);
      expect(countCalls(calls, `${BASE}/status-events`)).toBe(2);
      expect(countCalls(calls, `${BASE}/payments`)).toBe(2);
      expect(
        within(
          screen.getByRole('list', { name: '주문 상태 타임라인' }),
        ).getByText('주문 취소'),
      ).toBeTruthy();
    },
  );

  it.each([
    ['QUEUED', null, '주문 취소는 파일 확인이 끝나기 전까지 할 수 있어요.'],
    ['PRINTING', null, '출력을 시작한 주문은 취소할 수 없어요.'],
    ['COMPLETED', null, '출력을 시작한 주문은 취소할 수 없어요.'],
    // 재제작으로 확인 중에 돌아온 주문: '확인 중에만 취소'라고 하면 모순이라 출력 이력을 말한다
    [
      'REVIEWING',
      '2026-10-21T01:00:00Z',
      '출력을 시작한 주문은 취소할 수 없어요.',
    ],
  ] as const)(
    '%s 상태이거나 출력 이력이 있는 주문에는 취소 불가 안내를 표시한다',
    async (status, printingStartedAt, notice) => {
      backend({}, orderDetail({ status, printingStartedAt }));
      render(<OrderDetail />);
      await loaded();
      expect(screen.queryByRole('button', { name: '주문 취소' })).toBeNull();
      expect(screen.getByText(notice)).toBeTruthy();
    },
  );

  it.each(['SHIPPED', 'CANCELLED', 'REJECTED'] as const)(
    '%s로 끝난 주문에는 출력 이력이 있어도 취소 안내를 표시하지 않는다',
    async (status) => {
      backend({}, orderDetail({ status }));
      render(<OrderDetail />);
      await loaded();
      expect(screen.queryByRole('button', { name: '주문 취소' })).toBeNull();
      expect(screen.queryByText(/주문 취소는 접수/)).toBeNull();
      expect(screen.queryByText(/출력을 시작한 주문은/)).toBeNull();
    },
  );

  it('취소 확인창에서 돌아가면 주문을 유지한다', async () => {
    const calls = backend(
      {},
      orderDetail({ status: 'RECEIVED', printingStartedAt: null }),
    );
    render(<OrderDetail />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '돌아가기' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener()).toBeTruthy();
    expect(countCalls(calls, POST_CANCEL)).toBe(0);
  });

  it('취소 사이에 제작 대기로 바뀌면 이유를 표시하고 세 가지를 다시 받는다', async () => {
    let queued = false;
    const calls = backend({
      [BASE]: () =>
        json(
          200,
          orderDetail({
            status: queued ? 'QUEUED' : 'REVIEWING',
            printingStartedAt: null,
          }),
        ),
      [POST_CANCEL]: () => {
        queued = true;
        return apiError(409, 'INVALID_STATUS_TRANSITION');
      },
    });
    render(<OrderDetail />);
    const dialog = await openDialog();
    fireEvent.click(confirm(dialog));
    expect(
      await within(dialog).findByText('주문 상태가 바뀌어 취소할 수 없어요.'),
    ).toBeTruthy();
    expect(confirm(dialog)).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('button', { name: '돌아가기' }));
    expect(document.body.textContent).toContain('출력을 기다려요');
    expect(screen.queryByRole('button', { name: '주문 취소' })).toBeNull();
    expect(countCalls(calls, POST_CANCEL)).toBe(1);
    expect(countCalls(calls, BASE)).toBe(2);
    expect(countCalls(calls, `${BASE}/status-events`)).toBe(2);
    expect(countCalls(calls, `${BASE}/payments`)).toBe(2);
  });

  it('응답을 받지 못한 취소는 같은 키로 재시도하고 이미 취소된 응답을 처리한다', async () => {
    let attempts = 0;
    const calls = backend({
      [BASE]: () =>
        json(
          200,
          orderDetail({
            status: attempts > 1 ? 'CANCELLED' : 'RECEIVED',
            printingStartedAt: null,
          }),
        ),
      [POST_CANCEL]: () => {
        if (++attempts === 1) throw new TypeError('network lost');
        return json(200, {
          ...cancellation,
          fromStatus: 'CANCELLED',
          applied: false,
          notAppliedReason: 'DUPLICATE',
        });
      },
    });
    render(<OrderDetail />);
    const dialog = await openDialog();
    fireEvent.click(confirm(dialog));
    await within(dialog).findByText(/취소 여부를 확인하지 못했어요/);
    fireEvent.click(confirm(dialog));
    await screen.findByText('이미 취소된 주문이에요.');
    const keys = calls
      .filter((call) => call.method === 'POST')
      .map((call) => call.headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(screen.queryByRole('button', { name: '주문 취소' })).toBeNull();
  });

  it.each([
    [403, 'FORBIDDEN', '이 주문을 취소할 권한이 없어요.'],
    [
      404,
      'NOT_FOUND',
      '주문을 찾을 수 없어요. 내 주문 목록에서 다시 확인해주세요.',
    ],
  ] as const)(
    'API가 %s를 반환하면 취소를 잠그고 상태를 다시 조회한다',
    async (status, code, message) => {
      const calls = backend(
        { [POST_CANCEL]: () => apiError(status, code) },
        orderDetail({ status: 'RECEIVED', printingStartedAt: null }),
      );
      render(<OrderDetail />);
      const dialog = await openDialog();
      fireEvent.click(confirm(dialog));
      await within(dialog).findByText(message);
      expect(confirm(dialog)).toHaveProperty('disabled', true);
      expect(countCalls(calls, BASE)).toBe(2);
    },
  );
});

describe('07 주문 상세 (고객)', () => {
  it('불러오는 동안 안내하고, 끝나면 주문 정보를 실제 응답으로 보인다', async () => {
    backend();
    render(<OrderDetail />);

    expect(screen.getByRole('status').textContent).toBe(
      '주문을 불러오는 중이에요',
    );
    await loaded();

    expect(screen.getByText(ORDER_NO)).toBeTruthy();
    expect(document.body.textContent).toContain('2026-10-20 10:00');
    expect(document.body.textContent).toContain('제작하고 있어요');
    // 결제 상태는 결제 카드가 말해 머리 줄에 배지를 되풀이하지 않는다 (S15P31D110-348)
    expect(document.body.textContent).not.toContain('주문·결제 완료');
    expect(await screen.findByText('주문 대금 결제')).toBeTruthy();
  });

  it('주문 금액 카드 맨 아래의 주문서 PDF 받기로 이 주문의 PDF를 받는다', async () => {
    const calls = backend({
      [`${BASE}/pdf`]: () =>
        new Response('%PDF-1.4', {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="order-${ORDER_NO}.pdf"`,
          },
        }),
    });
    render(<OrderDetail />);
    await loaded();

    const amount = screen.getByRole('region', { name: '주문 금액' });
    const button = within(amount).getByRole('button', {
      name: '주문서 PDF 받기',
    });
    // 카드 맨 아래, 테두리 보조 버튼
    expect(amount.lastElementChild?.contains(button)).toBe(true);
    expect(button.dataset.variant).toBe('secondary');
    fireEvent.click(button);

    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    expect(saveFile.mock.calls[0]?.[1]).toBe(`order-${ORDER_NO}.pdf`);
    expect(countCalls(calls, `${BASE}/pdf`)).toBe(1);
  });

  it('고객 화면에는 출력용 파일 받기가 없다(직원 전용)', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();
    expect(screen.queryByRole('button', { name: /출력용 파일/ })).toBeNull();
    expect(document.body.textContent).not.toContain('출력용 파일');
  });

  it('취소된 주문에서도 주문서 PDF 받기를 숨기지 않는다', async () => {
    backend({}, orderDetail({ status: 'CANCELLED' }));
    render(<OrderDetail />);
    await loaded();
    expect(
      screen.getByRole('button', { name: '주문서 PDF 받기' }),
    ).toBeTruthy();
  });

  it('주문 · 이력 · 결제 · 재질 · 후공정을 각각 한 번씩 요청한다', async () => {
    const calls = backend();
    render(<OrderDetail />);
    await loaded();
    await screen.findByRole('list', { name: '주문 상태 타임라인' });
    await screen.findByText('주문 대금 결제');

    expect(countCalls(calls, `GET /api/v1/orders/${ORDER_NO}`)).toBe(1);
    expect(countCalls(calls, `${BASE}/status-events`)).toBe(1);
    expect(countCalls(calls, `${BASE}/payments`)).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/materials')).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/finishes')).toBe(1);
    expect(calls.find((c) => c.path.includes('status-events'))?.path).toBe(
      `/api/v1/orders/${ORDER_NO}/status-events?page=1&size=100`,
    );
    expect(calls.find((c) => c.path.includes('payments'))?.path).toBe(
      `/api/v1/orders/${ORDER_NO}/payments?page=1&size=100`,
    );
  });

  it('품목: 파일명 · 재질 · 후공정 · 레이어 · 수량 · 금액, 기본값이 아닌 출력 방향 · 희망 납기 · 재제작만', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();
    await screen.findByText('ABS 유사 레진 · 샌딩 · 레이어 0.1 mm · 10개');

    const items = card(/^품목/);
    const [first, second] = within(items).getAllByRole('listitem');
    expect(text(first)).toContain('bracket_v3.stl');
    expect(text(first)).toContain('1,000,000원');
    expect(text(first)).toContain('출력 방향X축 세움');
    expect(text(first)).toContain('희망 납기11월 10일');
    // 재제작 0회 · 원래 방향 · 품목 희망 납기 없음은 기본값이라 고객 화면에서 되풀이하지 않는다
    expect(text(first)).not.toContain('재제작');
    // 기본 후공정(서포트 제거)은 뺀다
    expect(text(first)).not.toContain('서포트 제거');
    // 품목 번호 · 외부 참조 · DFM 경고 동의는 운영자 화면(10)에만 보인다
    expect(text(first)).not.toContain('품목 번호');
    expect(text(first)).not.toContain('외부 참조');
    expect(text(first)).not.toContain('DFM 경고 동의');
    expect(text(second)).toContain('cover_plate.stl');
    expect(text(second)).toContain('ABS 유사 레진 · 레이어 0.1 mm · 2개');
    expect(text(second)).not.toContain('출력 방향');
    expect(text(second)).not.toContain('희망 납기');
    expect(text(second)).not.toContain('미입력');
  });

  it('재질 · 후공정 이름을 못 받아도 주문은 보이고 코드 대신 대체 문구로 보인다', async () => {
    backend({ 'GET /api/v1/materials': () => apiError(500, 'INTERNAL_ERROR') });
    render(<OrderDetail />);
    await loaded();

    expect(
      await screen.findByText(
        '선택한 재질 · 선택한 후처리 2개 · 레이어 0.1 mm · 10개',
      ),
    ).toBeTruthy();
  });

  it('금액: 청구 금액을 먼저, 금액 구성(품목 금액 합계 · 부가세 전 금액 · 부가세)과 희망 납기', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();

    const amount = text(card('주문 금액'));
    // 견적서 · 주문 확정과 같은 순서 · 이름. 고객 화면은 '공급가' 대신 '부가세 전 금액' (운영자 화면은 그대로)
    expect(amount).toContain(
      '청구 금액부가세 포함1,821,160원' +
        '금액 구성품목 금액 합계 (2품목)1,655,621원' +
        '부가세 전 금액품목 금액 합계를 100원 단위로 반올림1,655,600원' +
        '부가세 (10%)165,560원',
    );
    // 납기는 희망 납기만(예상 발송일은 받으면 곁에), 제작 기간은 두지 않는다 (S15P31D110-348)
    expect(amount).toContain('희망 납기11월 12일 (목)');
    expect(amount).not.toContain('제작 기간');
    expect(amount).not.toContain('예상 납기');
  });

  it.each([
    [
      'PRINTING',
      { statusOccurredAt: '2026-10-21T01:00:00Z' },
      '제작하고 있어요',
      '10월 21일 (수)에 출력을 시작했어요',
    ],
    ['QUEUED', {}, '출력을 기다려요'],
    [
      'SHIPPED',
      { statusOccurredAt: '2026-10-24T16:00:00Z' },
      '발송했어요',
      '10월 25일 (일)에 발송했어요',
    ],
    [
      'CANCELLED',
      { paymentStatus: 'REFUNDED' },
      '주문을 취소했어요',
      '1,821,160원을 환불했어요',
    ],
    [
      'CANCELLED',
      { paymentStatus: 'UNPAID' },
      '주문을 취소했어요',
      '결제 전이라 낼 돈은 없어요',
    ],
    [
      'REJECTED',
      { paymentStatus: 'REFUND_REQUESTED' },
      '주문을 진행할 수 없어요',
      '1,821,160원을 환불하고 있어요',
    ],
  ] as const)(
    '%s 상태는 제목이 지금 상황을, 제목 아래 한 줄이 그 밖의 것을 알린다',
    async (status, patch, title, sentence?: string) => {
      backend({}, orderDetail({ status, ...patch }));
      render(<OrderDetail />);
      const heading = await loaded();
      expect(text(heading)).toBe(title);
      // 예상 납기를 받는 동안은 한 줄을 비워 두어 기다린다
      if (sentence)
        await waitFor(() =>
          expect(text(heading.parentElement!)).toContain(sentence),
        );
    },
  );

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s로 끝난 주문은 청구 금액을 크게 두지 않고 납기를 감춘다',
    async (status) => {
      backend({}, orderDetail({ status, paymentStatus: 'REFUNDED' }));
      render(<OrderDetail />);
      await loaded();
      const amount = card('주문 금액');
      expect(text(amount)).toContain('청구 금액부가세 포함1,821,160원');
      expect(text(amount)).not.toContain('제작 기간');
      expect(amount.querySelector('.text-price')).toBeNull();
    },
  );

  it('이미 보낸 주문은 납기를 보이지 않는다', async () => {
    backend({}, orderDetail({ status: 'SHIPPED' }));
    render(<OrderDetail />);
    await loaded();
    expect(text(card('주문 금액'))).not.toContain('희망 납기');
    expect(document.body.textContent).not.toContain('제작 기간');
    expect(document.body.textContent).not.toContain('희망 납기 11월');
  });

  it('받는 곳: 05-3에서 입력한 받는 분 · 연락처 · 주소 · 배송 요청, 없으면 카드를 두지 않는다', async () => {
    backend(
      {},
      orderDetail({
        shipping: {
          recipientName: '김오리',
          phone: '01012345678',
          postalCode: '06236',
          address1: '서울 강남구 테헤란로 212',
          address2: '12층',
          note: '문 앞에 놓아주세요',
        },
      }),
    );
    const { unmount } = render(<OrderDetail />);
    await loaded();
    const shipping = text(card('받는 곳'));
    expect(shipping).toContain('김오리');
    expect(shipping).toContain('010-1234-5678');
    expect(shipping).toContain('(06236) 서울 강남구 테헤란로 212 12층');
    expect(shipping).toContain('배송 요청 문 앞에 놓아주세요');
    unmount();

    backend({}, orderDetail({ shipping: null }));
    render(<OrderDetail />);
    await loaded();
    expect(screen.queryByRole('region', { name: '받는 곳' })).toBeNull();
  });

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s로 끝난 주문은 보낼 물건이 없어 받는 곳을 보이지 않는다',
    async (status) => {
      backend(
        {},
        orderDetail({
          status,
          shipping: {
            recipientName: '김오리',
            phone: '01012345678',
            postalCode: '06236',
            address1: '서울 강남구 테헤란로 212',
            address2: null,
            note: null,
          },
        }),
      );
      render(<OrderDetail />);
      await loaded();
      expect(screen.queryByRole('region', { name: '받는 곳' })).toBeNull();
    },
  );

  it('결제 내역: 종류 · 수단 · 한국 시간 · 금액', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();

    expect(await screen.findByText('주문 대금 결제')).toBeTruthy();
    const payment = text(card('결제'));
    expect(payment).toContain('계좌이체 · 2026-10-21 11:10');
    expect(payment).toContain('1,821,160원');
    expect(payment).not.toContain('입금해주세요');
  });

  it('환불은 빼기로, 실패한 기록은 실패로 구분한다', async () => {
    backend({
      [`${BASE}/payments`]: () =>
        paymentsBody([
          orderPayment({ kind: 'REFUND', occurredAt: '2026-10-23T02:00:00Z' }),
          orderPayment({ status: 'FAILED', method: null }),
          orderPayment(),
        ]),
    });
    render(<OrderDetail />);
    await loaded();

    expect(await screen.findByText('주문 대금 환불')).toBeTruthy();
    const payment = text(card('결제'));
    expect(payment).toContain('−1,821,160원');
    expect(payment).toContain('주문 대금 결제 실패');
    // 수단이 없으면 시각만
    expect(payment).toContain('2026-10-21 11:10');
  });

  it('결제 전 주문은 제목 바로 아래에 입금할 금액 · 05-3과 같은 입금 계좌 · 제작 시작 시점을 알린다', async () => {
    backend(
      {
        [`${BASE}/payments`]: () => paymentsBody([]),
        [`${BASE}/status-events`]: () =>
          eventsBody([statusEvent(1, { actorType: 'CUSTOMER' })]),
      },
      orderDetail({
        status: 'RECEIVED',
        paymentStatus: 'UNPAID',
        printingStartedAt: null,
      }),
    );
    render(<OrderDetail />);
    await loaded();
    // 결제 기록이 없으면 빈 결제 카드를 두지 않는다 (S15P31D110-348)
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '결제' })).toBeNull(),
    );

    const header = screen.getByRole('heading', { level: 1 }).parentElement!;
    const head = text(header);
    expect(head).toContain('1,821,160원을 입금해주세요');
    expect(head).toContain('0000은행 · 예금주 000');
    expect(head).toContain('000-0000-0000-00');
    expect(head).toContain('입금이 확인되면 제작을 시작해요');
    expect(
      within(header).getByRole('button', { name: '계좌번호 복사' }),
    ).toBeTruthy();
    expect(head).toContain('입금이 확인되면 제작을 시작해요. 6영업일쯤 걸려요');
    // 같은 계좌를 결제 카드 등 다른 곳에서 다시 보이지 않는다(제목 아래의 휴대폰 상자 · 넓은 화면 한 줄 둘뿐)
    expect(screen.getAllByText('000-0000-0000-00')).toHaveLength(2);
    expect(head).toContain('입금 계좌 0000은행 000-0000-0000-00 · 예금주 000');
    // 제목이 입금을 기다린다고 말해 '결제 대기' 배지를 되풀이하지 않고, 운영 용어 '접수'를 제목에 두지 않는다
    expect(text(screen.getByRole('heading', { level: 1 }))).toBe(
      '입금을 기다려요',
    );
    expect(document.body.textContent).not.toContain('결제 대기');
    // 진행 상황의 지금 단계도 목록 칩과 같은 '입금 대기' (고객 상태 사전, S15P31D110-334)
    const timeline = await screen.findByRole('list', {
      name: '주문 상태 타임라인',
    });
    const current = within(timeline)
      .getAllByRole('listitem')
      .find((node) => node.getAttribute('aria-current') === 'step');
    expect(text(current!)).toContain('입금 대기');
    // 아직 시작하지 않은 단계는 한 문장으로 접는다 (S15P31D110-348)
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(1);
    expect(document.body.textContent).toContain(
      '입금이 확인되면 파일 확인 중 → 출력 대기 → 제작 중 → 제작 완료 → 발송 완료 순서로 진행해요',
    );
    // 결제 전에는 다시 견적 받기를 글자 버튼으로 낮춘다
    expect(
      screen.getByRole('button', { name: '다시 견적 받기' }).className,
    ).not.toContain('w-full');
    // 언제까지 취소할 수 있는지 미리 알린다
    expect(document.body.textContent).toContain(
      '파일 확인이 끝나기 전까지 취소할 수 있어요',
    );
  });

  it('입금 기한이 있으면 기한까지, 지났으면 노란 점과 함께 지났다고 알리고 계좌는 그대로 둔다 (S15P31D110-348)', async () => {
    const unpaid = orderDetail({ status: 'RECEIVED', paymentStatus: 'UNPAID' });
    const routes = { [`${BASE}/payments`]: () => paymentsBody([]) };
    backend(routes, { ...unpaid, paymentDueDate: '2026-11-16' });
    const first = render(<OrderDetail />);
    await loaded();
    expect(document.body.textContent).toContain(
      '11월 16일 (월)까지 1,821,160원을 입금해주세요',
    );
    first.unmount();

    backend(routes, {
      ...unpaid,
      paymentDueDate: '2026-11-06',
      paymentOverdue: true,
    });
    render(<OrderDetail />);
    const heading = await loaded();
    const header = heading.parentElement!;
    expect(text(header)).toContain('입금 기한이 지났어요');
    expect(text(header)).toContain(
      '지금 입금해도 확인해드려요. 필요 없으면 주문을 취소해주세요',
    );
    expect(text(header)).toContain('000-0000-0000-00');
    expect(heading.querySelector('.bg-warning')).not.toBeNull();
  });

  it('결제 전에 취소된 주문은 결제 없음이고 결제 안내를 하지 않는다', async () => {
    backend({}, orderDetail({ status: 'CANCELLED', paymentStatus: 'UNPAID' }));
    render(<OrderDetail />);
    await loaded();

    expect(document.body.textContent).not.toContain('입금해주세요');
    expect(document.body.textContent).toContain('결제 전이라 낼 돈은 없어요');
  });

  it('고객 귀책 재제작: 횟수 · 추가 청구 · 결제한 금액 · 새 예상 납기 · 추가 결제 대기', async () => {
    backend(
      {},
      orderDetail({
        remakeCount: 1,
        remakeCharge: {
          totalKrw: 84_000,
          vatKrw: 8_400,
          paidKrw: 0,
          pending: true,
          dueDate: '2026-11-14',
        },
      }),
    );
    render(<OrderDetail />);
    await loaded();

    const remake = text(card('재제작'));
    expect(remake).toContain('재제작 횟수1회');
    expect(remake).toContain('추가 청구 (부가세 전)84,000원');
    expect(remake).toContain('부가세8,400원');
    expect(remake).toContain('추가 청구 금액92,400원');
    expect(remake).toContain('결제한 금액0원');
    expect(remake).toContain('새 예상 납기11월 14일');
    // 입금할 금액 · 계좌 · 새 날짜는 제목 아래가 말한다 (S15P31D110-348)
    expect(remake).not.toContain('추가 결제가 확인되면');
    const header = screen.getByRole('heading', { level: 1 }).parentElement!;
    expect(text(header)).toContain('추가 금액 92,400원을 입금해주세요');
    expect(text(header)).toContain('000-0000-0000-00');
    expect(text(header)).toContain(
      '입금이 확인되면 다시 만들어요. 11월 14일 (토)쯤 보내드려요',
    );
    expect(text(card('주문 금액'))).not.toContain('재제작 예상 납기');
  });

  it('추가 비용이 없는 재제작(회사 사정)은 횟수만 있는 재제작 카드를 두지 않는다', async () => {
    backend({}, orderDetail({ remakeCount: 2 }));
    render(<OrderDetail />);
    await loaded();

    expect(screen.queryByRole('region', { name: '재제작' })).toBeNull();
    expect(document.body.textContent).not.toContain('입금해주세요');
  });

  it('추가 청구가 0원이어도 새 예상 납기가 있으면 재제작 카드를 둔다', async () => {
    const order = orderDetail({ remakeCount: 1 });
    backend(
      {},
      {
        ...order,
        remakeCharge: { ...order.remakeCharge, dueDate: '2026-11-14' },
      },
    );
    render(<OrderDetail />);
    await loaded();

    expect(text(card('재제작'))).toContain('새 예상 납기11월 14일');
  });

  it('재제작이 없으면 재제작 칸을 두지 않는다', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();

    expect(screen.queryByRole('region', { name: '재제작' })).toBeNull();
  });

  it('상태 이력은 고객 모양(한글 상태 · 글자 톤)으로 타임라인과 이력에 보인다', async () => {
    backend();
    render(<OrderDetail />);
    await loaded();

    const timeline = await screen.findByRole('list', {
      name: '주문 상태 타임라인',
    });
    const nodes = within(timeline).getAllByRole('listitem');
    expect(text(nodes[0])).toContain('주문 접수');
    expect(nodes[3].getAttribute('aria-current')).toBe('step');
    expect(text(nodes[3])).toContain('제작 중');
    expect(screen.getByRole('table', { name: '주문 상태 이력' })).toBeTruthy();
  });
});

describe('07 주문 상세 불러오기 실패', () => {
  it('없는 주문 · 남의 주문(404)은 찾을 수 없다고 안내하고 내 주문으로 보낸다', async () => {
    backend({ [BASE]: () => apiError(404, 'NOT_FOUND') });
    render(<OrderDetail />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('주문을 찾을 수 없어요');
    expect(
      within(alert)
        .getByRole('link', { name: '내 주문 보기' })
        .getAttribute('href'),
    ).toBe('/orders');
    expect(within(alert).queryByRole('button')).toBeNull();
  });

  it('서버 오류는 다시 시도로 같은 주문을 다시 받아 보인다', async () => {
    let fail = true;
    const calls = backend({
      [BASE]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : json(200, orderDetail()),
    });
    render(<OrderDetail />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('주문을 불러오지 못했어요');
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));

    await loaded();
    expect(countCalls(calls, BASE)).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('결제 내역만 실패해도 주문은 보이고, 그 자리에서 다시 불러온다', async () => {
    let fail = true;
    backend({
      [`${BASE}/payments`]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : paymentsBody(),
    });
    render(<OrderDetail />);
    await loaded();

    const alert = await screen.findByText('결제 내역을 불러오지 못했어요');
    expect(screen.getByText('bracket_v3.stl')).toBeTruthy();
    fail = false;
    fireEvent.click(
      within(alert.parentElement as HTMLElement).getByRole('button', {
        name: '다시 불러오기',
      }),
    );

    expect(await screen.findByText('주문 대금 결제')).toBeTruthy();
    expect(screen.queryByText('결제 내역을 불러오지 못했어요')).toBeNull();
  });

  it('상태 이력만 실패해도 주문은 보이고, 그 자리에서 다시 시도한다', async () => {
    let fail = true;
    backend({
      [`${BASE}/status-events`]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : eventsBody(),
    });
    render(<OrderDetail />);
    await loaded();

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByText('bracket_v3.stl')).toBeTruthy();
    fail = false;
    fireEvent.click(retry);

    expect(
      await screen.findByRole('list', { name: '주문 상태 타임라인' }),
    ).toBeTruthy();
  });

  it('결제 내역이 없으면 안내한다', async () => {
    backend({ [`${BASE}/payments`]: () => paymentsBody([]) });
    render(<OrderDetail />);
    await loaded();

    expect(await screen.findByText('결제 내역이 아직 없어요')).toBeTruthy();
  });
});

describe('07 주문 상세 갱신', () => {
  it('주문번호가 바뀌면 앞 주문을 숨기고, 늦게 온 앞 응답은 반영하지 않는다', async () => {
    const first = orderDetail({ orderNo: 'ORD-A' });
    const second = orderDetail({ orderNo: 'ORD-B', status: 'REVIEWING' });
    const secondReply = deferred<Response>();
    backend({
      'GET /api/v1/orders/ORD-A': () => json(200, first),
      'GET /api/v1/orders/ORD-A/status-events': () => eventsBody(),
      'GET /api/v1/orders/ORD-A/payments': () => paymentsBody(),
      'GET /api/v1/orders/ORD-B': () => secondReply.promise,
      'GET /api/v1/orders/ORD-B/status-events': () => eventsBody(),
      'GET /api/v1/orders/ORD-B/payments': () => paymentsBody(),
    });
    navigation.orderNo = 'ORD-A';
    const { rerender } = render(<OrderDetail />);
    await loaded();
    expect(screen.getByText('ORD-A')).toBeTruthy();

    navigation.orderNo = 'ORD-B';
    rerender(<OrderDetail />);

    expect(screen.queryByText('ORD-A')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(
      '주문을 불러오는 중이에요',
    );

    await act(async () => secondReply.resolve(json(200, second)));
    await loaded();
    expect(screen.getByText('ORD-B')).toBeTruthy();
    expect(screen.queryByText('ORD-A')).toBeNull();
    expect(document.body.textContent).toContain('파일을 확인하고 있어요');
  });

  it('주소의 주문번호는 풀어서 요청하고 다시 안전하게 인코딩한다', async () => {
    navigation.orderNo = 'A%2FB';
    const calls = backend({
      'GET /api/v1/orders/A%2FB': () =>
        json(200, orderDetail({ orderNo: 'A/B' })),
      'GET /api/v1/orders/A%2FB/status-events': () => eventsBody(),
      'GET /api/v1/orders/A%2FB/payments': () => paymentsBody(),
    });
    render(<OrderDetail />);
    await loaded();

    expect(screen.getByText('A/B')).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/orders/A%2FB')).toBe(1);
  });

  it('탭이 다시 보이면 주문 · 이력 · 결제를 같은 때에 조용히 다시 받아 바뀐 상태로 맞춘다', async () => {
    let current = orderDetail();
    let history = events;
    const calls = backend({
      [BASE]: () => json(200, current),
      [`${BASE}/status-events`]: () => eventsBody(history),
    });
    render(<OrderDetail />);
    await loaded();
    await screen.findByRole('list', { name: '주문 상태 타임라인' });
    expect(document.body.textContent).toContain('제작하고 있어요');

    // 다른 운영자가 제작을 마치고 출고했다
    current = orderDetail({ status: 'SHIPPED' });
    history = [
      ...events,
      statusEvent(5, { fromStatus: 'PRINTING', toStatus: 'COMPLETED' }),
      statusEvent(6, { fromStatus: 'COMPLETED', toStatus: 'SHIPPED' }),
    ];
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 6_000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // 다시 받는 동안에도 보이던 화면이 그대로다
    expect(screen.queryByText('주문을 불러오는 중이에요')).toBeNull();
    expect(screen.getByText('bracket_v3.stl')).toBeTruthy();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('발송했어요'),
    );
    await vi.waitFor(() => {
      const nodes = within(
        screen.getByRole('list', { name: '주문 상태 타임라인' }),
      ).getAllByRole('listitem');
      expect(nodes).toHaveLength(6);
      expect(nodes[5].getAttribute('aria-current')).toBe('step');
    });
    expect(countCalls(calls, BASE)).toBe(2);
    expect(countCalls(calls, `${BASE}/status-events`)).toBe(2);
    expect(countCalls(calls, `${BASE}/payments`)).toBe(2);
    // 재질 · 후공정 이름은 다시 받지 않는다
    expect(countCalls(calls, 'GET /api/v1/materials')).toBe(1);
  });

  it('다시 받다 실패해도 보이던 주문은 지우지 않고, 최신이 아닐 수 있다고 알리며 다시 확인할 수 있다', async () => {
    let fail = false;
    backend({
      [BASE]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : json(200, orderDetail()),
    });
    render(<OrderDetail />);
    await loaded();
    expect(screen.queryByRole('alert')).toBeNull();

    fail = true;
    await returnToTab();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('최신 주문 정보를 확인하지 못했어요');
    expect(screen.getByText('bracket_v3.stl')).toBeTruthy();
    // 처음 받기 실패 화면으로 바뀌지 않는다
    expect(screen.queryByText('주문을 불러오지 못했어요')).toBeNull();

    fail = false;
    fireEvent.click(
      within(alert).getByRole('button', { name: '다시 확인하기' }),
    );
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('bracket_v3.stl')).toBeTruthy();
  });
});

describe('07 주문 상세 부분 갱신 실패 (결제 안내가 모순되지 않는다)', () => {
  const PAID_NOTE = [
    '1,821,160원을 입금해주세요',
    '000-0000-0000-00',
    '입금이 확인되면 제작을 시작해요',
  ];

  it('결제한 뒤 탭으로 돌아왔는데 상세 요청만 실패하고 결제 내역은 성공하면 결제 안내를 숨기고 최신이 아님을 알린다', async () => {
    let detailFails = false;
    let payments = [] as ReturnType<typeof orderPayment>[];
    backend({
      [BASE]: () =>
        detailFails
          ? apiError(500, 'INTERNAL_ERROR')
          : json(
              200,
              orderDetail({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
            ),
      [`${BASE}/payments`]: () => paymentsBody(payments),
    });
    render(<OrderDetail />);
    await loaded();
    // 결제 전 · 결제 기록 없음: 빈 결제 카드 없이 입금 안내만 (S15P31D110-348)
    await waitFor(() =>
      expect(document.body.textContent).toContain('입금이 확인되면'),
    );
    expect(screen.queryByRole('region', { name: '결제' })).toBeNull();
    for (const note of PAID_NOTE)
      expect(document.body.textContent).toContain(note);

    // 고객이 입금하고 운영자가 확인한 뒤 고객이 탭으로 돌아왔다. 상세만 실패한다
    detailFails = true;
    payments = [orderPayment()];
    await returnToTab();
    await screen.findByText('주문 대금 결제');

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('최신 주문 정보를 확인하지 못했어요');
    expect(alert.textContent).toContain('결제 상태가 바뀌었을 수 있어요');
    const payment = text(card('결제'));
    expect(payment).toContain('1,821,160원');
    for (const note of PAID_NOTE)
      expect(document.body.textContent).not.toContain(note);
  });

  it('다시 확인하면 최신 상세로 바뀌어 안내가 풀리고 결제 완료로 보인다', async () => {
    let detail = orderDetail({ status: 'RECEIVED', paymentStatus: 'UNPAID' });
    let detailFails = false;
    backend({
      [BASE]: () =>
        detailFails ? apiError(500, 'INTERNAL_ERROR') : json(200, detail),
      [`${BASE}/payments`]: () => paymentsBody([orderPayment()]),
    });
    render(<OrderDetail />);
    await loaded();
    detailFails = true;
    await returnToTab();
    const alert = screen.getByRole('alert');
    // 상세는 결제 전으로 남아 있지만 결제 기록이 더 새로워 제목은 입금을 확인했다고 말하고, 어긋나는 '결제 대기' 배지는 두지 않는다
    expect(text(screen.getByRole('heading', { level: 1 }))).toBe(
      '입금을 확인했어요',
    );
    expect(document.body.textContent).not.toContain('결제 대기');

    detailFails = false;
    detail = orderDetail({ status: 'REVIEWING', paymentStatus: 'PAID' });
    fireEvent.click(
      within(alert).getByRole('button', { name: '다시 확인하기' }),
    );

    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(text(card('결제'))).toContain('주문 대금 결제');
    expect(document.body.textContent).toContain('파일을 확인하고 있어요');
    for (const note of PAID_NOTE)
      expect(document.body.textContent).not.toContain(note);
  });

  it('상세가 UNPAID로 남아 있어도 성공한 결제 기록이 있으면 결제 안내를 하지 않는다', async () => {
    backend(
      { [`${BASE}/payments`]: () => paymentsBody([orderPayment()]) },
      orderDetail({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
    );
    render(<OrderDetail />);
    await loaded();
    await screen.findByText('주문 대금 결제');

    for (const note of PAID_NOTE)
      expect(document.body.textContent).not.toContain(note);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('결제 내역만 다시 받다 실패하면 보이던 내역은 두고 알리며, 다시 확인하면 새 내역이 보인다', async () => {
    let fail = false;
    let rows = [orderPayment()];
    backend({
      [`${BASE}/payments`]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : paymentsBody(rows),
    });
    render(<OrderDetail />);
    await loaded();
    await screen.findByText('주문 대금 결제');

    fail = true;
    await returnToTab();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('최신 결제 내역을 확인하지 못했어요');
    expect(text(card('결제'))).toContain('주문 대금 결제');

    fail = false;
    rows = [
      orderPayment({ kind: 'REFUND', occurredAt: '2026-10-23T02:00:00Z' }),
      orderPayment(),
    ];
    fireEvent.click(
      within(alert).getByRole('button', { name: '다시 확인하기' }),
    );

    expect(await screen.findByText('주문 대금 환불')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('상태 이력만 다시 받다 실패하면 보이던 이력은 두고 알린다', async () => {
    let fail = false;
    backend({
      [`${BASE}/status-events`]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : eventsBody(),
    });
    render(<OrderDetail />);
    await loaded();
    await screen.findByRole('list', { name: '주문 상태 타임라인' });

    fail = true;
    await returnToTab();

    expect(screen.getByRole('alert').textContent).toContain(
      '최신 상태 이력을 확인하지 못했어요',
    );
    expect(
      screen.getByRole('list', { name: '주문 상태 타임라인' }),
    ).toBeTruthy();
  });

  it('주문번호가 바뀌면 앞 주문의 갱신 실패 안내를 넘기지 않는다', async () => {
    let fail = false;
    backend({
      [BASE]: () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : json(200, orderDetail()),
      'GET /api/v1/orders/ORD-B': () =>
        json(200, orderDetail({ orderNo: 'ORD-B' })),
      'GET /api/v1/orders/ORD-B/status-events': () => eventsBody(),
      'GET /api/v1/orders/ORD-B/payments': () => paymentsBody(),
    });
    const { rerender } = render(<OrderDetail />);
    await loaded();
    fail = true;
    await returnToTab();
    expect(screen.getByRole('alert')).toBeTruthy();

    navigation.orderNo = 'ORD-B';
    rerender(<OrderDetail />);
    await screen.findByText('ORD-B');

    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('07 주문 직후 확인 · 예상 납기', () => {
  const LIST = 'GET /api/v1/orders';
  const listBody = (expectedDueDate: string | null) =>
    json(200, {
      items: [{ orderNo: ORDER_NO, expectedDueDate }],
      page: 1,
      size: 20,
      total: 1,
    });
  const unpaid = () =>
    orderDetail({ status: 'RECEIVED', paymentStatus: 'UNPAID' });
  // 예상 납기가 지났는지 오늘(KST)과 비교하므로 오늘을 2026-11-05로 둔다(타이머는 진짜 그대로)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-05T03:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('주문하고 처음 오면(?placed=1) 제목이 주문했어요이고, 표시는 주소에서 지워 이 화면에 있는 동안만 유지한다', async () => {
    navigation.search = 'placed=1';
    backend({ [`${BASE}/payments`]: () => paymentsBody([]) }, unpaid());
    const { rerender } = render(<OrderDetail />);
    const heading = await loaded();
    expect(text(heading)).toBe('주문했어요');
    expect(navigation.replace).toHaveBeenCalledWith(`/orders/${ORDER_NO}`, {
      scroll: false,
    });
    // 할 일(입금)은 제목 바로 아래, '결제 대기' 배지는 되풀이하지 않는다
    const head = text(heading.parentElement!);
    expect(head).toContain('1,821,160원을 입금해주세요');
    expect(head).toContain('입금이 확인되면 제작을 시작해요. 6영업일쯤 걸려요');
    expect(head).not.toContain('결제 대기');
    await expectNoAxeViolations();

    // 화면 읽기 프로그램이 '주문했어요'와 할 일을 바로 읽게 제목으로 포커스를 옮긴다
    expect(document.activeElement).toBe(heading);
    expect(heading.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      document.getElementById(heading.getAttribute('aria-describedby')!)
        ?.textContent,
    ).toBe('10월 23일 (금)까지 1,821,160원을 입금해주세요');

    // 주소에서 표시가 지워져도 같은 화면에서는 그대로
    navigation.search = '';
    rerender(<OrderDetail />);
    expect(text(screen.getByRole('heading', { level: 1 }))).toBe('주문했어요');
  });

  it('새로고침 · 다시 방문(표시 없음)에는 평소 제목이고 주소를 바꾸지 않는다', async () => {
    backend({ [`${BASE}/payments`]: () => paymentsBody([]) }, unpaid());
    render(<OrderDetail />);
    const heading = await loaded();
    expect(text(heading)).toBe('입금을 기다려요');
    expect(navigation.replace).not.toHaveBeenCalled();
    // 평소에는 포커스를 옮기지 않는다
    expect(document.activeElement).not.toBe(heading);
    expect(heading.hasAttribute('tabindex')).toBe(false);
  });

  it('방금 주문했어도 이미 결제가 확인된 주문이면 지금 상황을 보인다', async () => {
    navigation.search = 'placed=1';
    backend({}, orderDetail({ status: 'RECEIVED', paymentStatus: 'PAID' }));
    render(<OrderDetail />);
    expect(text(await loaded())).toBe('입금을 확인했어요');
  });

  it('결제한 진행 중 주문은 주문 목록의 예상 납기로 언제 보내는지 알린다', async () => {
    const calls = backend({ [LIST]: () => listBody('2026-11-10') });
    render(<OrderDetail />);
    const heading = await loaded();
    expect(text(heading)).toBe('제작하고 있어요');
    await waitFor(() =>
      expect(text(heading.parentElement!)).toContain(
        '11월 10일 (화)쯤 보내드려요',
      ),
    );
    const list = calls.find((call) => call.path.startsWith('/api/v1/orders?'));
    const query = new URL(list!.path, 'http://localhost').searchParams;
    expect(query.get('q')).toBe(ORDER_NO);
    expect(query.get('status')).toBe('ALL');
    expect(query.get('due')).toBe('ALL');
  });

  it('예상 납기를 받는 동안에는 날짜 없는 문장을 먼저 보이지 않는다', async () => {
    const reply = deferred<Response>();
    backend({ [LIST]: () => reply.promise });
    render(<OrderDetail />);
    const heading = await loaded();
    expect(text(heading.parentElement!)).not.toContain('출력을 시작했어요');
    await act(async () => reply.resolve(listBody('2026-11-10')));
    await waitFor(() =>
      expect(text(heading.parentElement!)).toContain(
        '11월 10일 (화)쯤 보내드려요',
      ),
    );
  });

  it('예상 납기가 오늘보다 지났으면 지난 날짜 대신 늦어지고 있다고 알린다', async () => {
    backend(
      { [LIST]: () => listBody('2026-11-04') },
      orderDetail({ statusOccurredAt: '2026-10-21T01:00:00Z' }),
    );
    render(<OrderDetail />);
    const heading = await loaded();
    await waitFor(() =>
      expect(text(heading.parentElement!)).toContain(
        '예상보다 늦어지고 있어요',
      ),
    );
    expect(text(heading.parentElement!)).not.toContain('11월 4일');
  });

  it('예상 납기를 다시 받다 실패하면 보이던 날짜를 그대로 둔다', async () => {
    let fail = false;
    backend({
      [LIST]: () =>
        fail ? apiError(503, 'SERVICE_UNAVAILABLE') : listBody('2026-11-10'),
    });
    render(<OrderDetail />);
    const heading = await loaded();
    await waitFor(() =>
      expect(text(heading.parentElement!)).toContain(
        '11월 10일 (화)쯤 보내드려요',
      ),
    );
    fail = true;
    await returnToTab();
    expect(text(heading.parentElement!)).toContain(
      '11월 10일 (화)쯤 보내드려요',
    );
  });

  it('예상 납기를 못 받으면 날짜 없이 출력을 시작한 날을 알린다', async () => {
    backend(
      { [LIST]: () => apiError(503, 'SERVICE_UNAVAILABLE') },
      orderDetail({ statusOccurredAt: '2026-10-21T01:00:00Z' }),
    );
    render(<OrderDetail />);
    const heading = await loaded();
    await waitFor(() =>
      expect(text(heading.parentElement!)).toContain(
        '10월 21일 (수)에 출력을 시작했어요',
      ),
    );
    expect(text(heading.parentElement!)).not.toContain('쯤 보내드려요');
  });

  it.each([
    ['결제 전', { status: 'RECEIVED', paymentStatus: 'UNPAID' }],
    ['출고', { status: 'SHIPPED' }],
    ['취소', { status: 'CANCELLED', paymentStatus: 'REFUNDED' }],
  ] as const)('%s 주문은 예상 납기를 받지 않는다', async (_, patch) => {
    const calls = backend(
      { [`${BASE}/payments`]: () => paymentsBody([]) },
      orderDetail(patch),
    );
    render(<OrderDetail />);
    await loaded();
    await waitFor(() =>
      expect(document.body.textContent).toMatch(
        /결제 내역이 아직 없어요|입금해주세요/,
      ),
    );
    expect(countCalls(calls, LIST)).toBe(0);
  });
});
