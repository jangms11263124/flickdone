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
import OpsOrdersPage from '@/app/backoffice/(console)/ops/orders/page';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import {
  orderDetail,
  orderItem,
  orderPayment,
  CATALOG,
} from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';

const { saveFile, startDownload } = vi.hoisted(() => ({
  saveFile: vi.fn(),
  startDownload: vi.fn(),
}));
vi.mock('@/lib/save-file', () => ({ saveFile, startDownload }));

const navigation = vi.hoisted(() => ({
  search: '',
  orderNo: 'ORD-261020-0003',
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => navigation.router,
}));

type Routes = Parameters<typeof fakeBackend>[0];

const ORDER_NO = 'ORD-261020-0003';
const BASE = `GET /api/v1/orders/${ORDER_NO}`;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const events = [
  statusEvent(1, { actorType: 'CUSTOMER' }),
  statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
];
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

function backend(routes: Routes = {}, order = orderDetail({ customer })) {
  return fakeBackend({
    [BASE]: () => json(200, order),
    [`${BASE}/status-events`]: () => pageBody(events),
    [`${BASE}/payments`]: () => pageBody([orderPayment()]),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    ...routes,
  });
}

beforeEach(() => {
  setAccessToken('test-token');
  navigation.search = '';
  navigation.orderNo = ORDER_NO;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const loaded = () => screen.findByRole('region', { name: '주문 요약' });
const card = (name: string | RegExp) => screen.getByRole('region', { name });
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

describe('10 운영자 주문 상세 (조회)', () => {
  it('주문 · 이력 · 결제 · 재질 · 후공정을 각각 한 번씩 실제 API로 조회한다', async () => {
    const calls = backend();
    render(<OpsOrderDetailPage />);
    expect(screen.getByRole('status').textContent).toBe(
      '주문을 불러오는 중이에요.',
    );
    await loaded();
    await screen.findByText('주문 대금 결제');
    await screen.findByRole('list', { name: '주문 상태 타임라인' });

    expect(screen.getByRole('heading', { name: '주문 상세' })).toBeTruthy();
    expect(screen.getByText(ORDER_NO)).toBeTruthy();
    expect(countCalls(calls, BASE)).toBe(1);
    expect(countCalls(calls, `${BASE}/status-events`)).toBe(1);
    expect(countCalls(calls, `${BASE}/payments`)).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/materials')).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/finishes')).toBe(1);
  });

  it('운영자도 고객 화면과 같은 주문서 PDF 받기로 이 주문의 PDF를 받는다', async () => {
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
    render(<OpsOrderDetailPage />);
    await loaded();

    fireEvent.click(
      within(card('주문 금액')).getByRole('button', {
        name: '주문서 PDF 받기',
      }),
    );
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    expect(saveFile.mock.calls[0]?.[1]).toBe(`order-${ORDER_NO}.pdf`);
    expect(countCalls(calls, `${BASE}/pdf`)).toBe(1);
  });

  it('제작 중인 주문은 품목마다 출력용 파일 받기가 있고, 누른 품목의 전체 번호로 받는다', async () => {
    const calls = backend({
      [`${BASE}/items/${ORDER_NO}-02/production-file`]: () =>
        json(200, {
          url: 'https://storage.example.com/output-02.stl?X-Amz=1',
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          unit: 'MM',
        }),
    });
    render(<OpsOrderDetailPage />);
    await loaded();

    const items = card(/^품목/);
    expect(
      within(items).getByRole('button', {
        name: `${ORDER_NO}-01 출력용 파일 받기`,
      }),
    ).toBeTruthy();
    fireEvent.click(
      within(items).getByRole('button', {
        name: `${ORDER_NO}-02 출력용 파일 받기`,
      }),
    );

    await waitFor(() =>
      expect(startDownload).toHaveBeenCalledWith(
        'https://storage.example.com/output-02.stl?X-Amz=1',
      ),
    );
    expect(
      countCalls(calls, `${BASE}/items/${ORDER_NO}-02/production-file`),
    ).toBe(1);
    expect(
      countCalls(calls, `${BASE}/items/${ORDER_NO}-01/production-file`),
    ).toBe(0);
  });

  it('출고된 주문은 출력용 파일 받기 대신 받을 수 있는 상태를 안내한다', async () => {
    backend({}, orderDetail({ customer, status: 'SHIPPED' }));
    render(<OpsOrderDetailPage />);
    await loaded();

    expect(
      within(card(/^품목/)).queryByRole('button', { name: /출력용 파일 받기/ }),
    ).toBeNull();
    expect(
      screen.getAllByText(
        '출력용 파일은 제작 대기 · 제작 중 · 제작 완료 주문에서만 받을 수 있어요.',
      ),
    ).toHaveLength(2);
  });

  it('기존 필터 · 페이지로 목록에 돌아간다', async () => {
    navigation.search = new URLSearchParams({
      returnTo: '/backoffice/ops/orders?status=ALL&due=ALL&email=ap&page=2',
    }).toString();
    backend();
    render(<OpsOrderDetailPage />);
    await loaded();

    expect(
      screen.getByRole('link', { name: '주문 목록으로' }).getAttribute('href'),
    ).toBe('/backoffice/ops/orders?status=ALL&due=ALL&email=ap&page=2');
  });

  it('주문 요약: 운영자용 상태 배지와 접수 · 상태 변경 시각(한국 시간)', async () => {
    backend();
    render(<OpsOrderDetailPage />);
    const summary = await loaded();

    expect(summary.textContent).toContain('주문 상태');
    expect(summary.textContent).toContain('결제');
    expect(summary.textContent).toContain('접수 2026-10-20 10:00');
    expect(summary.textContent).toContain('상태 변경 2026-10-21 10:00');
  });

  it.each([
    ['01098765432', '010-9876-5432'],
    ['0111234567', '011-123-4567'],
    ['021234567', '02-123-4567'],
    ['0212345678', '02-1234-5678'],
    ['0311234567', '031-123-4567'],
    ['06412345678', '064-1234-5678'],
    ['0701234567', '070-123-4567'],
    ['07012345678', '070-1234-5678'],
  ])(
    '받는 분 연락처 %s를 %s로 표시하고 주문 고객과 구분한다',
    async (phone, formattedPhone) => {
      backend(
        {},
        orderDetail({
          customer,
          shipping: {
            recipientName: '이수령',
            phone,
            postalCode: '12345',
            address1: '테스트 배송지',
            address2: null,
            note: null,
          },
        }),
      );
      render(<OpsOrderDetailPage />);
      await loaded();

      const info = card('고객');
      expect(info.textContent).toContain('받는 분이수령');
      expect(info.textContent).toContain(`받는 분 연락처${formattedPhone}`);
      expect(info.textContent).not.toContain(customer.name);
      expect(info.textContent).not.toContain(customer.phone);
      expect(
        within(info).getByRole('link', { name: customer.email }),
      ).toBeTruthy();
    },
  );

  it('고객: 이름 · 이메일 · 전화번호. 미입력은 미입력으로 보이고 고객 키가 없으면 카드를 두지 않는다', async () => {
    backend();
    const { unmount } = render(<OpsOrderDetailPage />);
    await loaded();
    const info = card('고객');
    expect(info.textContent).toContain('김고객');
    expect(info.textContent).toContain('010-1234-5678');
    expect(
      within(info)
        .getByRole('link', { name: 'kim@example.com' })
        .getAttribute('href'),
    ).toBe('mailto:kim@example.com');
    unmount();

    backend(
      {},
      orderDetail({ customer: { ...customer, name: null, phone: null } }),
    );
    const second = render(<OpsOrderDetailPage />);
    await loaded();
    expect(card('고객').textContent).toContain('이름미입력');
    expect(card('고객').textContent).toContain('전화번호미입력');
    second.unmount();

    backend({}, orderDetail());
    render(<OpsOrderDetailPage />);
    await loaded();
    expect(screen.queryByRole('region', { name: '고객' })).toBeNull();
  });

  it('검토 정보: 견적 · DFM 경고 동의 시각 · 제작 대기 진입 · 출력 시작 · 검토 표시', async () => {
    backend(
      {},
      orderDetail({
        customer,
        dfmWarnAcknowledgedAt: '2026-10-20T01:30:00Z',
        reviewFlags: ['DUE_DATE_AT_RISK', 'NEW_FLAG'],
        printingStartedAt: null,
      }),
    );
    render(<OpsOrderDetailPage />);
    await loaded();

    const review = card('검토 정보');
    expect(review.textContent).toContain('Q-261020-0007 · 리비전 1');
    expect(review.textContent).toContain('DFM 경고 동의2026-10-20 10:30');
    expect(review.textContent).toContain('제작 대기 진입2026-10-21 09:00');
    expect(review.textContent).toContain('출력 시작아직 없음');
    const flags = within(review).getByRole('list', { name: '검토 표시' });
    expect(flags.textContent).toContain('예상 납기가 희망 납기보다 늦어요');
    // 명세에 없는 값은 코드 그대로
    expect(flags.textContent).toContain('NEW_FLAG');
  });

  it('검토 표시가 없고 동의도 없으면 동의 없음으로 보이고 표시 목록은 없다', async () => {
    backend();
    render(<OpsOrderDetailPage />);
    await loaded();

    const review = card('검토 정보');
    expect(review.textContent).toContain('DFM 경고 동의동의 없음');
    expect(within(review).queryByRole('list')).toBeNull();
  });

  it('품목: 고객 화면의 내용에 제작 지시용 품목 번호 · 외부 참조 · DFM 경고 동의 규칙을 더한다', async () => {
    backend(
      {},
      orderDetail({
        customer,
        items: [
          orderItem({
            externalRef: 'MES-7781',
            acknowledgedWarnRules: ['MIN_WALL', 'OVERHANG'],
          }),
          orderItem({ itemNo: 'ORD-261020-0003-02', fileName: 'plain.stl' }),
        ],
      }),
    );
    render(<OpsOrderDetailPage />);
    await loaded();
    // 재질 이름은 카탈로그를 받은 뒤 바뀐다. 두 품목이 같은 조건이라 모두 바뀔 때까지 기다린다
    await vi.waitFor(() =>
      expect(
        screen.getAllByText('ABS 유사 레진 · 샌딩 · 레이어 0.1 mm · 10개'),
      ).toHaveLength(2),
    );

    const [first, second] = within(card(/^품목/)).getAllByRole('listitem');
    expect(first.textContent).toContain('bracket_v3.stl');
    expect(first.textContent).toContain('출력 방향X축 세움');
    expect(first.textContent).toContain('품목 번호ORD-261020-0003-01');
    expect(first.textContent).toContain('외부 참조MES-7781');
    expect(first.textContent).toContain(
      'DFM 경고 동의최소 벽 두께 · 과다 서포트',
    );
    // 외부 참조 · 동의한 규칙이 없으면 줄을 두지 않는다
    expect(second.textContent).toContain('품목 번호ORD-261020-0003-02');
    expect(second.textContent).not.toContain('외부 참조');
    expect(second.textContent).not.toContain('DFM 경고 동의');
  });

  it('금액 · 결제 내역을 보이되 고객용 결제 안내는 결제 전 주문에서도 보이지 않는다', async () => {
    backend(
      {
        [`${BASE}/payments`]: () => pageBody([]),
      },
      orderDetail({ customer, status: 'RECEIVED', paymentStatus: 'UNPAID' }),
    );
    render(<OpsOrderDetailPage />);
    await loaded();
    await screen.findByText('결제 내역이 아직 없어요');

    expect(card('주문 금액').textContent).toContain('1,821,160원');
    expect(card('결제').textContent).not.toContain('결제할 금액');
    expect(card('결제').textContent).not.toContain(
      '결제가 확인되면 제작을 시작해요',
    );
  });

  it('재제작: 추가 결제 대기 문구가 운영자 기준이다', async () => {
    backend(
      {},
      orderDetail({
        customer,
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
    render(<OpsOrderDetailPage />);
    await loaded();

    const remake = card('재제작');
    expect(remake.textContent).toContain('92,400원');
    expect(remake.textContent).toContain(
      '추가 결제 입금 확인을 기다리고 있어요',
    );
    expect(remake.textContent).not.toContain('다시 제작을 시작해요');
  });

  it('재제작이 없으면 재제작 카드를 두지 않는다', async () => {
    backend();
    render(<OpsOrderDetailPage />);
    await loaded();

    expect(screen.queryByRole('region', { name: '재제작' })).toBeNull();
  });

  it('상태 이력은 운영자용(실제 API source)으로 읽는다', async () => {
    const calls = backend();
    render(<OpsOrderDetailPage />);
    await loaded();
    await screen.findByRole('list', { name: '주문 상태 타임라인' });

    expect(calls.find((c) => c.path.includes('status-events'))?.path).toBe(
      `/api/v1/orders/${ORDER_NO}/status-events?page=1&size=100`,
    );
    // 운영자 화면의 이력은 상태 코드와 순번을 보인다 (고객 화면은 한글만)
    expect(
      within(screen.getByRole('table')).getAllByRole('row').length,
    ).toBeGreaterThan(1);
  });
});

describe('10 운영자 주문 상세 (오류 · 갱신)', () => {
  it('없는 주문과 조회 오류를 안내하고 실패한 주문을 다시 조회한다', async () => {
    let response = apiError(500, 'INTERNAL_SERVER_ERROR');
    backend({ [BASE]: () => response });
    render(<OpsOrderDetailPage />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '불러오지 못했어요',
    );

    response = apiError(404, 'NOT_FOUND');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await vi.waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        '주문을 찾을 수 없어요.',
      ),
    );
  });

  it('결제 내역만 실패해도 주문은 보이고 그 자리에서 다시 불러온다', async () => {
    let fail = true;
    backend({
      [`${BASE}/payments`]: () =>
        fail
          ? apiError(500, 'INTERNAL_SERVER_ERROR')
          : pageBody([orderPayment()]),
    });
    render(<OpsOrderDetailPage />);
    await loaded();
    expect(
      (await screen.findByText('결제 내역을 불러오지 못했어요')).textContent,
    ).toBeTruthy();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('주문 대금 결제')).toBeTruthy();
  });

  it('탭에 돌아와 다시 받다 실패하면 보이던 주문은 두고 최신이 아님을 알린다', async () => {
    let fail = false;
    backend({
      [BASE]: () =>
        fail
          ? apiError(500, 'INTERNAL_SERVER_ERROR')
          : json(200, orderDetail({ customer })),
    });
    render(<OpsOrderDetailPage />);
    await loaded();
    expect(screen.queryByRole('alert')).toBeNull();

    fail = true;
    await returnToTab();

    expect((await screen.findByRole('alert')).textContent).toContain(
      '최신 주문 정보를 확인하지 못했어요',
    );
    expect(screen.getByText(ORDER_NO)).toBeTruthy();
    expect(card('고객').textContent).toContain('김고객');
  });

  it('탭에 돌아오면 주문 · 이력 · 결제를 같은 때에 다시 받는다', async () => {
    const calls = backend();
    render(<OpsOrderDetailPage />);
    await loaded();
    await screen.findByText('주문 대금 결제');
    await screen.findByRole('list', { name: '주문 상태 타임라인' });

    await returnToTab();

    expect(countCalls(calls, BASE)).toBe(2);
    expect(countCalls(calls, `${BASE}/status-events`)).toBe(2);
    expect(countCalls(calls, `${BASE}/payments`)).toBe(2);
  });
});

// 접근 제어는 backoffice/(console)/layout.tsx가 맡는다 (layout.test.tsx)
describe('운영자 주문 목록', () => {
  it('목록 페이지가 주문 목록 API를 한 번 조회한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/orders': () =>
        json(200, { items: [], total: 0, page: 1, size: 20 }),
    });
    render(<OpsOrdersPage />);
    expect(
      await screen.findByRole('heading', { name: '주문 관리' }),
    ).toBeTruthy();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
  });
});
