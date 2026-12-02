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
  countCalls,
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
const series = (values: Partial<StatsTimeseries> = {}): StatsTimeseries => ({
  metric: 'ORDERS',
  granularity: 'DAY',
  from: '2026-11-01',
  to: '2026-11-09',
  points: [
    { start: '2026-11-01', value: 2 },
    { start: '2026-11-02', value: 0 },
    { start: '2026-11-03', value: 5 },
  ],
  ...values,
});
const queryOf = (path: string) =>
  Object.fromEntries(new URL(path, 'https://stats.invalid').searchParams);
const seriesCalls = (calls: BackendCall[]) =>
  calls.filter((call) =>
    call.path.startsWith('/api/v1/admin/stats/timeseries'),
  );
const trendSection = () => screen.findByRole('region', { name: '추이' });
/** 추이의 지표·단위 선택 칸(label)에서 value를 고른다 */
const pickTrendOption = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  // 한국 시간 2026-11-09 12:00. 기간을 정하지 않으면 11-01 ~ 11-09
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-09T03:00:00Z') });
  setAccessToken('test-token');
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('추이 차트', () => {
  it('요약과 같은 기간(정하지 않았으면 서버 규칙으로 채운 기간)으로 요청하고 합계를 보인다', async () => {
    const calls = fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    await within(section).findByRole('img');

    expect(queryOf(seriesCalls(calls)[0].path)).toEqual({
      metric: 'ORDERS',
      granularity: 'DAY',
      from: '2026-11-01',
      to: '2026-11-09',
    });
    expect(seriesCalls(calls)[0].headers.get('Authorization')).toBe(
      'Bearer test-token',
    );
    expect(section.textContent).toContain('일별 접수 주문 합계 7건');
    const chart = within(section).getByRole('img');
    expect(chart.getAttribute('aria-label')).toContain(
      '일별 접수 주문 추이, 2026-11-01부터 2026-11-09까지. 합계 7건, 가장 큰 구간 2026-11-03 5건',
    );
    expect(within(section).getAllByTestId('trend-bar')).toHaveLength(3);
    expect(section.textContent).toContain('단위: 건');
  });

  it('주소의 기간 · 지표 · 단위로 요청하고 금액은 원 단위로 안내한다', async () => {
    navigation.search =
      'from=2026-09-01&to=2026-11-09&metric=REVENUE&granularity=MONTH';
    const calls = fakeBackend({
      [SUMMARY]: () => json(200, summary({ from: '2026-09-01' })),
      [TIMESERIES]: () =>
        json(
          200,
          series({
            metric: 'REVENUE',
            granularity: 'MONTH',
            from: '2026-09-01',
            points: [
              { start: '2026-09-01', value: 100000 },
              { start: '2026-10-01', value: 0 },
              { start: '2026-11-01', value: 425000 },
            ],
          }),
        ),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    await within(section).findByRole('img');

    expect(queryOf(seriesCalls(calls)[0].path)).toEqual({
      metric: 'REVENUE',
      granularity: 'MONTH',
      from: '2026-09-01',
      to: '2026-11-09',
    });
    expect((screen.getByLabelText('지표') as HTMLSelectElement).value).toBe(
      'REVENUE',
    );
    expect((screen.getByLabelText('단위') as HTMLSelectElement).value).toBe(
      'MONTH',
    );
    expect(section.textContent).toContain('월별 순매출 합계 525,000원');
    expect(section.textContent).toContain('단위: 원, 부가세 제외');
    // 세로축은 만 단위로 줄여 쓴다
    expect(section.textContent).toContain('40만');
  });

  it('지표 · 단위를 고르면 기간을 유지한 채 주소를 바꾼다', async () => {
    navigation.search = 'from=2026-10-01&to=2026-10-31';
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    await trendSection();

    pickTrendOption('지표', 'REVENUE');
    expect(navigation.router.replace).toHaveBeenLastCalledWith(
      '/backoffice/ops/dashboard?from=2026-10-01&to=2026-10-31&metric=REVENUE',
      { scroll: false },
    );
    pickTrendOption('단위', 'WEEK');
    expect(navigation.router.replace).toHaveBeenLastCalledWith(
      '/backoffice/ops/dashboard?from=2026-10-01&to=2026-10-31&granularity=WEEK',
      { scroll: false },
    );
  });

  it('기간을 바꿔 조회해도 고른 지표 · 단위를 유지한다', async () => {
    navigation.search = 'metric=REVENUE&granularity=WEEK';
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    await trendSection();

    fireEvent.change(screen.getByLabelText('시작일'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    expect(navigation.router.push).toHaveBeenCalledWith(
      '/backoffice/ops/dashboard?from=2026-10-01&metric=REVENUE&granularity=WEEK',
      { scroll: false },
    );
  });

  it('같은 기간으로 조회를 다시 누르면 요약과 추이를 함께 다시 불러온다', async () => {
    const calls = fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    await within(await trendSection()).findByRole('img');

    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => {
      expect(countCalls(calls, SUMMARY)).toBe(2);
      expect(countCalls(calls, TIMESERIES)).toBe(2);
    });
    expect(navigation.router.push).not.toHaveBeenCalled();
  });

  it('구간이 너무 많으면 요청하지 않고 단위를 키우라고 안내한다(요약은 그대로)', async () => {
    navigation.search = 'from=2025-01-01&to=2026-11-09';
    const calls = fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const section = await trendSection();

    expect(within(section).getByRole('alert').textContent).toContain(
      '일 단위로는 구간 366개까지',
    );
    await screen.findByRole('region', { name: '기간 실적' });
    expect(seriesCalls(calls)).toHaveLength(0);
    expect(within(section).queryByRole('img')).toBeNull();
  });

  it('기간에 값이 없으면 안내하고 0 눈금의 빈 차트를 둔다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () =>
        json(
          200,
          series({
            points: [
              { start: '2026-11-01', value: 0 },
              { start: '2026-11-02', value: 0 },
            ],
          }),
        ),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    expect(
      await within(section).findByText('이 기간에는 접수된 주문이 없어요.'),
    ).toBeTruthy();
    expect(section.textContent).toContain('합계 0건');
    expect(within(section).getByRole('img')).toBeTruthy();
  });

  it('순매출이 음수인 구간은 빨간 막대로 0 아래에 그린다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () =>
        json(
          200,
          series({
            metric: 'REVENUE',
            points: [
              { start: '2026-11-01', value: 30000 },
              { start: '2026-11-02', value: -10000 },
            ],
          }),
        ),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    const bars = await within(section).findAllByTestId('trend-bar');
    expect(bars[0].getAttribute('class')).toContain('fill-primary');
    expect(bars[1].getAttribute('class')).toContain('fill-danger');
    expect(section.textContent).toContain('합계 20,000원');
  });

  it('같은 값을 접근할 수 있는 표로도 보인다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    await within(section).findByRole('img');

    fireEvent.click(within(section).getByText('값 표로 보기'));
    const rows = within(within(section).getByRole('table')).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toEqual([
      '날짜접수 주문',
      '2026-11-012건',
      '2026-11-020건',
      '2026-11-035건',
    ]);
  });

  it('값 표 상자는 스크롤되므로 이름 있는 영역으로 키보드 포커스를 받는다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    await within(section).findByRole('img');

    const box = within(section).getByRole('region', {
      name: '일별 접수 주문 값 표',
    });
    expect(box.getAttribute('tabindex')).toBe('0');
    expect(within(box).getByRole('table')).toBeTruthy();
    box.focus();
    expect(document.activeElement).toBe(box);
  });

  it('막대 위에 마우스를 올리면 그 구간의 값을 말풍선으로 보인다', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 600,
      bottom: 200,
      width: 600,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const section = await trendSection();
    const cover = await within(section).findByTestId('trend-hover');

    // 세 구간 중 가운데(300 / 600)
    fireEvent.pointerMove(cover, { clientX: 300 });
    const tip = within(section).getByTestId('trend-tooltip');
    expect(tip.textContent).toContain('2026-11-02');
    expect(tip.textContent).toContain('0건');

    fireEvent.pointerMove(cover, { clientX: 590 });
    expect(within(section).getByTestId('trend-tooltip').textContent).toContain(
      '5건',
    );
    fireEvent.pointerLeave(cover);
    expect(within(section).queryByTestId('trend-tooltip')).toBeNull();
  });

  it('추이 조회에 실패해도 요약은 그대로 보이고, 다시 시도는 추이만 다시 부른다', async () => {
    let fail = true;
    const calls = fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () =>
        fail ? apiError(500, 'INTERNAL') : json(200, series()),
    });
    render(<OpsDashboard />);
    await screen.findByRole('region', { name: '기간 실적' });
    const section = await trendSection();
    const alert = await within(section).findByRole('alert');
    expect(alert.textContent).toContain('추이를 불러오지 못했어요');

    fail = false;
    fireEvent.click(within(section).getByRole('button', { name: '다시 시도' }));
    await within(section).findByRole('img');
    expect(countCalls(calls, TIMESERIES)).toBe(2);
    expect(countCalls(calls, SUMMARY)).toBe(1);
  });

  it('403이면 권한 안내만, 400이면 조건 확인 안내만 하고 다시 시도를 두지 않는다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () => apiError(403, 'FORBIDDEN'),
    });
    const view = render(<OpsDashboard />);
    let section = await trendSection();
    expect((await within(section).findByRole('alert')).textContent).toContain(
      '운영자와 관리자만',
    );
    expect(
      within(section).queryByRole('button', { name: '다시 시도' }),
    ).toBeNull();
    view.unmount();

    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'granularity', reason: 'x' }] },
          },
        }),
    });
    render(<OpsDashboard />);
    section = await trendSection();
    expect((await within(section).findByRole('alert')).textContent).toContain(
      '조회 기간과 단위를 확인해주세요',
    );
    expect(
      within(section).queryByRole('button', { name: '다시 시도' }),
    ).toBeNull();
  });

  it('조건을 바꾸면 이전 조건의 늦은 응답이 새 차트를 덮지 않는다', async () => {
    const pending: Array<(response: Response) => void> = [];
    fakeBackend({
      [SUMMARY]: () => json(200, summary()),
      [TIMESERIES]: () =>
        new Promise<Response>((resolve) => pending.push(resolve)),
    });
    const view = render(<OpsDashboard />);
    await waitFor(() => expect(pending).toHaveLength(1));
    navigation.search = 'metric=REVENUE';
    view.rerender(<OpsDashboard />);
    await waitFor(() => expect(pending).toHaveLength(2));

    pending[1](
      json(
        200,
        series({
          metric: 'REVENUE',
          points: [{ start: '2026-11-01', value: 70000 }],
        }),
      ),
    );
    const section = await trendSection();
    await waitFor(() =>
      expect(section.textContent).toContain('순매출 합계 70,000원'),
    );
    pending[0](json(200, series()));
    await vi.waitFor(() => undefined);
    expect(section.textContent).toContain('순매출 합계 70,000원');
    expect(section.textContent).not.toContain('접수 주문 합계');
  });
});

describe('요약과 추이의 일치', () => {
  it('추이의 합계는 같은 기간 요약의 접수 건수와 같다', async () => {
    fakeBackend({
      [SUMMARY]: () => json(200, summary({ orderCount: 7 })),
      [TIMESERIES]: () => json(200, series()),
    });
    render(<OpsDashboard />);
    const period = await screen.findByRole('region', { name: '기간 실적' });
    const section = await trendSection();
    await within(section).findByRole('img');
    expect(within(period).getByText('7건')).toBeTruthy();
    expect(section.textContent).toContain('합계 7건');
  });
});
