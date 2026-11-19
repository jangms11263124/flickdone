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
import {
  apiError,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { StatsSummary, StatsTimeseries } from '../api/stats-api';
import { OpsDashboard } from './ops-dashboard';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => navigation.router,
}));

const SUMMARY = 'GET /api/v1/admin/stats/summary';
const TIMESERIES = 'GET /api/v1/admin/stats/timeseries';

const timeseries = (): StatsTimeseries => ({
  metric: 'ORDERS',
  granularity: 'DAY',
  from: '2026-11-01',
  to: '2026-11-03',
  points: [
    { start: '2026-11-01', value: 2 },
    { start: '2026-11-02', value: 0 },
    { start: '2026-11-03', value: 5 },
  ],
});
// 추이 요청은 이 시험의 관심이 아니므로 기본으로 성공시키고, 요약 요청만 따로 센다
const backend = (routes: Parameters<typeof fakeBackend>[0]) =>
  fakeBackend({ [TIMESERIES]: () => json(200, timeseries()), ...routes });
const summaryOf = (calls: BackendCall[]) =>
  calls.filter((call) => call.path.startsWith('/api/v1/admin/stats/summary'));

const summary = (values: Partial<StatsSummary> = {}): StatsSummary => ({
  from: '2026-11-01',
  to: '2026-11-09',
  statusCounts: {
    RECEIVED: 3,
    REVIEWING: 1,
    QUEUED: 2,
    PRINTING: 1,
    COMPLETED: 0,
    SHIPPED: 5,
    CANCELLED: 1,
    REJECTED: 0,
  },
  orderCount: 7,
  revenue: {
    orderKrw: 540000,
    remakeKrw: 12000,
    refundKrw: 27000,
    netKrw: 525000,
  },
  ...values,
});
const queryOf = (path: string) =>
  Object.fromEntries(new URL(path, 'https://stats.invalid').searchParams);

beforeEach(() => {
  setAccessToken('test-token');
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('주문 현황판 요약', () => {
  it('불러오는 동안 안내하고, 상태별 주문 수와 기간 접수 건수·매출을 보인다', async () => {
    const calls = backend({ [SUMMARY]: () => json(200, summary()) });
    render(<OpsDashboard />);
    expect(screen.getAllByRole('status')[0].textContent).toContain(
      '불러오는 중',
    );

    const statuses = await screen.findByRole('region', { name: '상태별 주문' });
    const links = within(statuses).getAllByRole('link');
    expect(links).toHaveLength(8);
    expect(links[0].textContent).toBe('RECEIVED3건');
    expect(links[5].textContent).toBe('SHIPPED5건');
    expect(links[0].getAttribute('href')).toBe(
      '/backoffice/ops/orders?status=RECEIVED&due=ALL',
    );

    const period = screen.getByRole('region', { name: '기간 실적' });
    expect(within(period).getByText('7건')).toBeTruthy();
    expect(within(period).getByText('525,000원')).toBeTruthy();
    expect(within(period).getByText('540,000원')).toBeTruthy();
    expect(within(period).getByText('12,000원')).toBeTruthy();
    expect(period.textContent).toContain('−27,000원');
    expect(screen.getByRole('banner').textContent).toContain(
      '기간 2026-11-01 ~ 2026-11-09',
    );
    // 기간을 정하지 않으면 서버가 이번 달 1일 ~ 오늘로 채운다
    expect(queryOf(summaryOf(calls)[0].path)).toEqual({});
    expect(summaryOf(calls)[0].headers.get('Authorization')).toBe(
      'Bearer test-token',
    );
  });

  it('부가세 제외 매출과 재제작 · 환불 반영 기준을 안내한다', async () => {
    backend({ [SUMMARY]: () => json(200, summary()) });
    render(<OpsDashboard />);
    await screen.findByRole('region', { name: '기간 실적' });
    expect(screen.getByText(/부가세를 뺀 공급가/)).toBeTruthy();
    expect(
      screen.getByText(/재제작 추가 대금은 입금을 확인한 만큼/),
    ).toBeTruthy();
    expect(
      screen.getByText(/환불을 요청만 한 주문은 아직 빼지 않아요/),
    ).toBeTruthy();
    expect(screen.getByText('순매출 (부가세 제외)')).toBeTruthy();
  });

  it('주소의 기간으로 조회하고 입력 칸에 채운다', async () => {
    navigation.search = 'from=2026-10-01&to=2026-10-31';
    const calls = backend({
      [SUMMARY]: () =>
        json(200, summary({ from: '2026-10-01', to: '2026-10-31' })),
    });
    render(<OpsDashboard />);
    await screen.findByRole('region', { name: '기간 실적' });
    expect(queryOf(summaryOf(calls)[0].path)).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect((screen.getByLabelText('시작일') as HTMLInputElement).value).toBe(
      '2026-10-01',
    );
    expect((screen.getByLabelText('종료일') as HTMLInputElement).value).toBe(
      '2026-10-31',
    );
    expect(
      screen.getByRole('link', { name: '이번 달로' }).getAttribute('href'),
    ).toBe('/backoffice/ops/dashboard');
  });

  it.each([
    ['기간을 정하지 않은 채', '', {}],
    [
      '주소의 기간 그대로',
      'from=2026-10-01&to=2026-10-31',
      { from: '2026-10-01', to: '2026-10-31' },
    ],
  ])(
    '%s 조회를 다시 누르면 주소를 옮기지 않고 같은 조건으로 다시 불러온다',
    async (_name, search, query) => {
      navigation.search = search;
      let orderCount = 7;
      const calls = backend({
        [SUMMARY]: () => json(200, summary({ orderCount })),
      });
      render(<OpsDashboard />);
      const period = await screen.findByRole('region', { name: '기간 실적' });
      expect(period.textContent).toContain('7건');

      // 그 사이 주문이 더 접수됐다
      orderCount = 9;
      fireEvent.click(screen.getByRole('button', { name: '조회' }));

      await waitFor(() =>
        expect(
          screen.getByRole('region', { name: '기간 실적' }).textContent,
        ).toContain('9건'),
      );
      expect(summaryOf(calls)).toHaveLength(2);
      expect(queryOf(summaryOf(calls)[1].path)).toEqual(query);
      expect(navigation.router.push).not.toHaveBeenCalled();
    },
  );

  it('기간을 골라 조회하면 주소에 기간을 싣는다', async () => {
    backend({ [SUMMARY]: () => json(200, summary()) });
    render(<OpsDashboard />);
    await screen.findByRole('region', { name: '기간 실적' });
    expect(screen.queryByRole('link', { name: '이번 달로' })).toBeNull();

    fireEvent.change(screen.getByLabelText('시작일'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(screen.getByLabelText('종료일'), {
      target: { value: '2026-10-15' },
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(navigation.router.push).toHaveBeenCalledWith(
      '/backoffice/ops/dashboard?from=2026-10-01&to=2026-10-15',
      { scroll: false },
    );
  });

  it('시작일이 종료일보다 늦으면 이유를 보이고 조회하지 않는다', async () => {
    backend({ [SUMMARY]: () => json(200, summary()) });
    render(<OpsDashboard />);
    await screen.findByRole('region', { name: '기간 실적' });

    fireEvent.change(screen.getByLabelText('시작일'), {
      target: { value: '2026-10-20' },
    });
    fireEvent.change(screen.getByLabelText('종료일'), {
      target: { value: '2026-10-10' },
    });
    expect(screen.getByRole('alert').textContent).toContain('시작일 이후');
    const button = screen.getByRole('button', { name: '조회' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.submit(screen.getByRole('search', { name: '조회 기간' }));
    expect(navigation.router.push).not.toHaveBeenCalled();
  });

  it('주소를 고쳐 거절될 기간을 넣어도 요청하지 않고 이유를 보인다', async () => {
    navigation.search = 'from=2026-11-09&to=2026-11-01';
    const calls = backend({ [SUMMARY]: () => json(200, summary()) });
    render(<OpsDashboard />);
    expect(screen.getAllByRole('alert')[0].textContent).toContain(
      '시작일 이후',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(summaryOf(calls)).toHaveLength(0);
    expect(screen.queryByRole('region', { name: '기간 실적' })).toBeNull();
  });

  it('기간에 접수·매출이 없으면 안내한다(상태별 수는 그대로)', async () => {
    backend({
      [SUMMARY]: () =>
        json(
          200,
          summary({
            orderCount: 0,
            revenue: { orderKrw: 0, remakeKrw: 0, refundKrw: 0, netKrw: 0 },
          }),
        ),
    });
    render(<OpsDashboard />);
    expect(
      await screen.findByText('이 기간에는 접수된 주문도 매출도 없어요.'),
    ).toBeTruthy();
    const statuses = screen.getByRole('region', { name: '상태별 주문' });
    expect(within(statuses).getAllByRole('link')[0].textContent).toBe(
      'RECEIVED3건',
    );
    expect(screen.queryByText('아직 접수된 주문이 없어요.')).toBeNull();
  });

  it('주문이 하나도 없으면 아직 없다고 안내하고 0건을 보인다', async () => {
    backend({
      [SUMMARY]: () =>
        json(
          200,
          summary({
            statusCounts: {
              RECEIVED: 0,
              REVIEWING: 0,
              QUEUED: 0,
              PRINTING: 0,
              COMPLETED: 0,
              SHIPPED: 0,
              CANCELLED: 0,
              REJECTED: 0,
            },
            orderCount: 0,
            revenue: { orderKrw: 0, remakeKrw: 0, refundKrw: 0, netKrw: 0 },
          }),
        ),
    });
    render(<OpsDashboard />);
    expect(await screen.findByText('아직 접수된 주문이 없어요.')).toBeTruthy();
    const statuses = screen.getByRole('region', { name: '상태별 주문' });
    expect(within(statuses).getAllByRole('link')[0].textContent).toBe(
      'RECEIVED0건',
    );
    expect(
      screen.getByRole('region', { name: '기간 실적' }).textContent,
    ).toContain('0원');
  });

  it('순매출이 음수면 부호를 그대로 보인다(환불이 더 큰 기간)', async () => {
    backend({
      [SUMMARY]: () =>
        json(
          200,
          summary({
            revenue: {
              orderKrw: 0,
              remakeKrw: 0,
              refundKrw: 5000,
              netKrw: -5000,
            },
          }),
        ),
    });
    render(<OpsDashboard />);
    const period = await screen.findByRole('region', { name: '기간 실적' });
    expect(period.textContent).toContain('-5,000원');
    expect(period.textContent).toContain('−5,000원');
  });

  it('조회에 실패하면 안내하고 다시 시도로 다시 조회한다', async () => {
    let fail = true;
    const calls = backend({
      [SUMMARY]: () =>
        fail ? apiError(500, 'INTERNAL') : json(200, summary()),
    });
    render(<OpsDashboard />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('불러오지 못했어요');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('region', { name: '기간 실적' });
    expect(summaryOf(calls)).toHaveLength(2);
  });

  it('403이면 권한 안내만 하고 다시 시도를 보이지 않는다', async () => {
    backend({ [SUMMARY]: () => apiError(403, 'FORBIDDEN') });
    render(<OpsDashboard />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('운영자와 관리자만');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('서버가 기간을 거절하면(400) 기간 확인 안내만 한다', async () => {
    backend({
      [SUMMARY]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'from', reason: 'x' }] },
          },
        }),
    });
    render(<OpsDashboard />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('조회 기간을 확인해주세요');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('기간을 바꾸면 이전 기간의 늦은 응답이 새 화면을 덮지 않는다', async () => {
    const pending: Array<(response: Response) => void> = [];
    backend({
      [SUMMARY]: () =>
        new Promise<Response>((resolve) => pending.push(resolve)),
    });
    const view = render(<OpsDashboard />);
    await waitFor(() => expect(pending).toHaveLength(1));
    navigation.search = 'from=2026-10-01&to=2026-10-31';
    view.rerender(<OpsDashboard />);
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[1](
      json(
        200,
        summary({ from: '2026-10-01', to: '2026-10-31', orderCount: 9 }),
      ),
    );
    await screen.findByRole('region', { name: '기간 실적' });
    pending[0](json(200, summary({ orderCount: 1 })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const period = screen.getByRole('region', { name: '기간 실적' });
    expect(period.textContent).toContain('9건');
    expect(period.textContent).not.toContain('1건접수');
  });
});
