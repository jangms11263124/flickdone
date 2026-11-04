// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ReviewQueueSource,
  ReviewTask,
  ReviewTaskDetail,
  ReviewTaskPage,
} from '../types';
import { ReviewQueue } from './review-queue';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation.router,
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

const task = (taskId: string, patch: Partial<ReviewTask> = {}): ReviewTask => ({
  taskId,
  quoteNo: `Q-${taskId}`,
  status: 'OPEN',
  reasonCodes: ['HIGH_AMOUNT'],
  reviewItemNos: [],
  total: 3_200_000,
  expectedReplyAt: null,
  createdAt: '2026-11-02T00:00:00Z',
  ...patch,
});
const page = (
  items: ReviewTask[],
  patch: Partial<ReviewTaskPage> = {},
): ReviewTaskPage => ({
  items,
  total: items.length,
  page: 1,
  size: 20,
  ...patch,
});
const detail = (
  taskId: string,
  patch: Partial<ReviewTaskDetail> = {},
): ReviewTaskDetail => ({
  taskId,
  status: 'OPEN',
  reasons: [
    { code: 'HIGH_AMOUNT', detail: '공급가가 기준 금액 이상입니다.' },
    { code: 'DFM_FAIL', itemNo: 2 },
  ],
  expectedReplyAt: null,
  createdAt: '2026-11-02T00:00:00Z',
  resolvedAt: null,
  resolutionNote: null,
  rejectionReason: null,
  quote: {
    quoteNo: `Q-${taskId}`,
    status: 'IN_REVIEW',
    customer: null,
    requestText: null,
    customerNote: null,
    needsReview: true,
  },
  revision: {
    revisionNo: 2,
    createdByType: 'CUSTOMER',
    requestedDueDate: null,
  },
  items: [
    {
      itemNo: 2,
      file: {
        fileId: 'file-2',
        name: 'sample.stl',
        status: 'UPLOADED',
        unit: 'MM',
        deleted: false,
      },
      analysis: null,
      calcStatus: 'NOT_COMPUTED',
      pricingSource: null,
      options: {
        materialCode: null,
        layerHeightMm: null,
        quantity: null,
        finishCodes: [],
        orientation: null,
      },
      requestedMaterialText: '내열 소재',
      requestedFinishText: null,
      price: null,
      leadTimeBusinessDays: null,
      dfm: { verdict: null, checks: [] },
      ragMatches: [],
    },
  ],
  summary: {
    itemsTotal: null,
    total: null,
    vat: null,
    totalWithVat: null,
    leadTimeBusinessDays: null,
    dfmVerdict: null,
  },
  aiCalls: [],
  ...patch,
});
function sourceFor(items: ReviewTask[] = [task('first'), task('second')]) {
  return {
    list: vi.fn<ReviewQueueSource['list']>().mockResolvedValue(page(items)),
    detail: vi
      .fn<ReviewQueueSource['detail']>()
      .mockImplementation(async (id) => detail(id)),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function open(source: ReviewQueueSource) {
  const view = render(<ReviewQueue source={source} />);
  return {
    ...view,
    navigate(href: string) {
      navigation.search = new URL(href, 'http://localhost').search;
      view.rerender(<ReviewQueue source={source} />);
    },
  };
}
const reviewList = () => screen.findByRole('list', { name: '견적 검토 목록' });
const selected = () => screen.getByRole('region', { name: '검토 상세' });

beforeEach(() => {
  navigation.search = '';
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('견적 검토 큐', () => {
  it('카드에 대기 시간·공급가·사유 칩을 보이고 처리된 건은 접수 일시를 보인다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T03:20:00Z'));
    const source = sourceFor([
      task('waiting', {
        reasonCodes: ['MIN_WALL_UNCERTAIN', 'MANUAL_PRICE_CHANGE', 'NEW_CODE'],
      }),
      task('done', { status: 'APPROVED' }),
    ]);
    open(source);
    const list = await reviewList();
    const card = (quoteNo: string) =>
      within(list).getByRole('link', { name: quoteNo }).closest('li')!;
    const waiting = card('Q-waiting');
    const done = card('Q-done');
    expect(waiting.textContent).toContain('대기 3시간 20분');
    expect(waiting.textContent).not.toContain('접수');
    for (const label of [
      '벽 두께 판정 불확실',
      '수동 단가 옵션 변경',
      'NEW_CODE',
    ]) {
      expect(waiting.textContent).toContain(label);
    }
    expect(done.textContent).toContain('접수 2026-11-02 09:00');
    expect(done.textContent).not.toContain('대기');
    expect(list.textContent).not.toContain('회신');
  });

  it('기본 OPEN 목록·공급가·품목 대상·KST 일시와 선택 전 안내를 보인다', async () => {
    const source = sourceFor([
      task('first'),
      task('second', { total: null, reviewItemNos: [2, 3] }),
      task('zero', { total: 0 }),
    ]);
    open(source);
    const list = await reviewList();
    expect(source.list.mock.calls[0][0]).toEqual({
      status: 'OPEN',
      page: 1,
      size: 20,
    });
    expect(source.detail).not.toHaveBeenCalled();
    expect(list.textContent).toContain('3,200,000원');
    expect(list.textContent).toContain('0원');
    expect(list.textContent).toContain('검토 후 확정');
    expect(list.textContent).toContain('품목 2, 3');
    expect(list.textContent).toContain('견적 전체');
    expect(list.textContent).toContain('고액 견적');
    expect(screen.getByText('샘플 데이터')).toBeTruthy();
    expect(
      within(selected()).getByText('검토할 견적을 선택해주세요'),
    ).toBeTruthy();
  });

  it('목록 로딩·빈 상태를 표시하며 상세를 임의로 선택하지 않는다', async () => {
    const pending = deferred<ReviewTaskPage>();
    const source = sourceFor();
    source.list.mockReturnValueOnce(pending.promise);
    open(source);
    expect(screen.getByText('검토 목록을 불러오는 중이에요')).toBeTruthy();
    await act(async () => pending.resolve(page([])));
    expect(screen.getByText('검토 대기 건이 없어요')).toBeTruthy();
    expect(screen.queryByRole('list', { name: '견적 검토 목록' })).toBeNull();
    expect(
      screen.queryByRole('navigation', { name: '페이지 이동' }),
    ).toBeNull();
    expect(source.detail).not.toHaveBeenCalled();
  });

  it('상태·사유 조건과 페이지를 유지하며 조건 변경 시 1페이지와 선택 해제로 이동한다', async () => {
    navigation.search =
      '?status=APPROVED&reason=HIGH_AMOUNT&page=2&taskId=first';
    const source = sourceFor();
    source.list.mockResolvedValue(
      page([task('first')], { page: 2, total: 45 }),
    );
    open(source);
    await reviewList();
    expect(source.list.mock.calls[0][0]).toEqual({
      status: 'APPROVED',
      reason: 'HIGH_AMOUNT',
      page: 2,
      size: 20,
    });
    expect(
      screen.getByRole('link', { name: '다음 페이지' }).getAttribute('href'),
    ).toBe('/ops/reviews?status=APPROVED&reason=HIGH_AMOUNT&page=3');
    expect(
      screen.getByRole('link', { name: '이전 페이지' }).getAttribute('href'),
    ).toBe('/ops/reviews?status=APPROVED&reason=HIGH_AMOUNT');
    fireEvent.change(screen.getByLabelText('검토 상태'), {
      target: { value: 'REJECTED' },
    });
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/ops/reviews?status=REJECTED&reason=HIGH_AMOUNT',
    );
    fireEvent.change(screen.getByLabelText('검토 사유'), {
      target: { value: 'DFM_FAIL' },
    });
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/ops/reviews?status=APPROVED&reason=DFM_FAIL',
    );
  });

  it('선택한 건만 불러오고 품목·견적 사유와 미확정 금액을 상세에 표시한다', async () => {
    const source = sourceFor();
    const view = open(source);
    const list = await reviewList();
    view.navigate(
      within(list)
        .getByRole('link', { name: 'Q-second' })
        .getAttribute('href')!,
    );
    const panel = selected();
    await within(panel).findByRole('heading', { name: 'Q-second' });
    expect(source.detail.mock.calls.map(([id]) => id)).toEqual(['second']);
    expect(
      within(list)
        .getByRole('link', { name: 'Q-second' })
        .getAttribute('aria-current'),
    ).toBe('true');
    expect(panel.textContent).toContain('고액 견적 · 견적 전체');
    expect(panel.textContent).toContain('DFM 확인 필요 · 품목 2');
    expect(panel.textContent).toContain('2차');
    expect(panel.textContent).toContain('비회원');
    expect(panel.textContent).toContain('sample.stl');
    expect(panel.textContent).toContain('내열 소재');
    expect(panel.textContent).toContain('검토 후 확정');
    expect(panel.textContent).not.toContain('0원');
    expect(panel.textContent).toContain('미판정');
    expect(screen.queryByRole('button', { name: /승인|조정|반려/ })).toBeNull();
    view.navigate(
      within(panel)
        .getByRole('link', { name: '선택 해제' })
        .getAttribute('href')!,
    );
    expect(
      within(selected()).getByText('검토할 견적을 선택해주세요'),
    ).toBeTruthy();
    expect(source.list).toHaveBeenCalledTimes(1);
  });

  it('상세 로딩 중 빠르게 다른 건을 선택해도 이전 응답이 새 선택을 덮지 않는다', async () => {
    const first = deferred<ReviewTaskDetail>();
    const second = deferred<ReviewTaskDetail>();
    const source = sourceFor();
    source.detail.mockImplementation((id) =>
      id === 'first' ? first.promise : second.promise,
    );
    const view = open(source);
    await reviewList();
    view.navigate('/ops/reviews?taskId=first');
    expect(
      within(selected()).getByText('검토 상세를 불러오는 중이에요'),
    ).toBeTruthy();
    await act(async () => {});
    const firstSignal = source.detail.mock.calls[0][1];
    view.navigate('/ops/reviews?taskId=second');
    expect(firstSignal.aborted).toBe(true);
    await act(async () => second.resolve(detail('second')));
    await within(selected()).findByRole('heading', { name: 'Q-second' });
    await act(async () => first.resolve(detail('first')));
    expect(
      within(selected()).queryByRole('heading', { name: 'Q-first' }),
    ).toBeNull();
    expect(
      within(selected()).getByRole('heading', { name: 'Q-second' }),
    ).toBeTruthy();
  });

  it('새 상세 로딩 시 이전 상세를 숨기고 선택 해제 후 늦은 응답도 숨긴다', async () => {
    const pending = deferred<ReviewTaskDetail>();
    const source = sourceFor();
    source.detail
      .mockResolvedValueOnce(detail('first'))
      .mockReturnValueOnce(pending.promise);
    navigation.search = '?taskId=first';
    const view = open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    view.navigate('/ops/reviews?taskId=second');
    expect(
      within(selected()).queryByRole('heading', { name: 'Q-first' }),
    ).toBeNull();
    await act(async () => {});
    const signal = source.detail.mock.calls[1][1];
    view.navigate('/ops/reviews');
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(detail('second')));
    expect(
      within(selected()).getByText('검토할 견적을 선택해주세요'),
    ).toBeTruthy();
  });

  it('목록 오류 재시도는 같은 조건을 사용하며 중복 재시도 버튼을 숨긴다', async () => {
    navigation.search = '?status=ADJUSTED&reason=DFM_FAIL&page=2';
    const pending = deferred<ReviewTaskPage>();
    const source = sourceFor();
    source.list
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(pending.promise);
    open(source);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      '검토 목록을 불러오지 못했어요',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
    await act(async () =>
      pending.resolve(page([task('retried')], { page: 2, total: 21 })),
    );
    await reviewList();
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(source.list.mock.calls[1][0]).toEqual(source.list.mock.calls[0][0]);
  });

  it('상세 오류를 목록과 독립적으로 표시하고 선택한 건만 다시 불러온다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.detail.mockRejectedValueOnce(new Error('missing'));
    open(source);
    await within(selected()).findByRole('alert');
    expect(await reviewList()).toBeTruthy();
    fireEvent.click(
      within(selected()).getByRole('button', { name: '다시 불러오기' }),
    );
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    expect(source.list).toHaveBeenCalledTimes(1);
    expect(source.detail.mock.calls.map(([id]) => id)).toEqual([
      'first',
      'first',
    ]);
  });

  it('조건 변경 시 이전 목록을 즉시 숨기고 늦게 도착한 응답을 버린다', async () => {
    const pending = deferred<ReviewTaskPage>();
    const source = sourceFor();
    source.list
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page([task('rejected', { status: 'REJECTED' })]));
    const view = open(source);
    await act(async () => {});
    const signal = source.list.mock.calls[0][1];
    view.navigate('/ops/reviews?status=REJECTED');
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('list', { name: '견적 검토 목록' })).toBeNull();
    await reviewList();
    await act(async () => pending.resolve(page([task('old')])));
    expect(screen.queryByRole('link', { name: 'Q-old' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Q-rejected' })).toBeTruthy();
  });

  it('검색 결과 없음과 범위를 벗어난 페이지를 구분하고 조건을 보존해 첫 페이지로 보낸다', async () => {
    navigation.search = '?status=ADJUSTED&reason=NEW_REASON&page=9';
    const source = sourceFor();
    source.list
      .mockResolvedValueOnce(page([], { page: 9, total: 22 }))
      .mockResolvedValueOnce(page([]));
    const view = open(source);
    await screen.findByText('이 페이지에는 검토 건이 없어요');
    expect(
      screen.getByRole('link', { name: '첫 페이지로' }).getAttribute('href'),
    ).toBe('/ops/reviews?status=ADJUSTED&reason=NEW_REASON');
    expect(screen.getByLabelText<HTMLSelectElement>('검토 사유').value).toBe(
      'NEW_REASON',
    );
    view.navigate('/ops/reviews?reason=NEW_REASON');
    await screen.findByText('조건에 맞는 검토 건이 없어요');
    expect(
      screen.getByRole('link', { name: '필터 초기화' }).getAttribute('href'),
    ).toBe('/ops/reviews');
  });

  it('반려 결과·긴 텍스트·알 수 없는 사유와 선택 URL의 상세를 안전하게 표시한다', async () => {
    navigation.search = '?status=REJECTED&taskId=resolved';
    const source = sourceFor();
    source.detail.mockResolvedValue(
      detail('resolved', {
        status: 'REJECTED',
        resolvedAt: '2026-11-03T02:00:00Z',
        rejectionReason: '조건 재확인',
        resolutionNote: '운영자 메모',
        reasons: [
          { code: 'NEW_REASON', detail: '<img src=x onerror=alert(1)>' },
        ],
      }),
    );
    open(source);
    const panel = selected();
    await within(panel).findByRole('heading', { name: 'Q-resolved' });
    expect(panel.textContent).toContain('NEW_REASON · 견적 전체');
    expect(panel.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(panel.querySelector('img')).toBeNull();
    expect(panel.textContent).toContain('반려 사유 · 조건 재확인');
    expect(panel.textContent).toContain('처리일 · 2026-11-03 11:00');
    expect(panel.textContent).toContain('운영자 메모');
  });

  it('화면을 떠나면 목록과 상세의 진행 중 요청을 취소한다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.list.mockReturnValue(new Promise(() => {}));
    source.detail.mockReturnValue(new Promise(() => {}));
    const view = open(source);
    await act(async () => {});
    view.unmount();
    expect(source.list.mock.calls[0][1].aborted).toBe(true);
    expect(source.detail.mock.calls[0][1].aborted).toBe(true);
  });
});
