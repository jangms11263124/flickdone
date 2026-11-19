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
import { ApiError } from '@/lib/api/api-error';
import { samplePolicy } from '@/features/masters/test/sample-policy';
import { REVIEW_REVALIDATE_AFTER_MS } from '../hooks/use-review-resource';
import type {
  ReviewQueueSource,
  ReviewResolution,
  ReviewTask,
  ReviewTaskDetail,
  ReviewTaskPage,
} from '../types';
import { ReviewQueue } from './review-queue';
import { pricedItem, richDetail } from './review-queue.fixtures';

// 품목 조정 대화상자가 쓰는 정책 조회. 이 시험의 관심사가 아니라 샘플 정책으로 대체한다
const policyApi = vi.hoisted(() => ({ fetchPolicy: vi.fn() }));
vi.mock('@/features/masters/api/masters-api', () => policyApi);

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
    specFile: null,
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
      wallExcludedObservation: null,
      meshErrors: null,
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
const resolution = (
  status: ReviewResolution['status'],
  patch: Partial<ReviewResolution['quote']> = {},
): ReviewResolution => ({
  taskId: 'first',
  status,
  quote: {
    quoteNo: 'Q-first',
    status: status === 'REJECTED' ? 'REJECTED' : 'QUOTED',
    expiresAt: status === 'REJECTED' ? null : '2026-11-30T14:59:00Z',
    ...patch,
  },
});
function sourceFor(items: ReviewTask[] = [task('first'), task('second')]) {
  return {
    list: vi.fn<ReviewQueueSource['list']>().mockResolvedValue(page(items)),
    detail: vi
      .fn<ReviewQueueSource['detail']>()
      .mockImplementation(async (id) => detail(id)),
    approve: vi
      .fn<ReviewQueueSource['approve']>()
      .mockResolvedValue(resolution('APPROVED')),
    reject: vi
      .fn<ReviewQueueSource['reject']>()
      .mockResolvedValue(resolution('REJECTED')),
    adjust: vi
      .fn<ReviewQueueSource['adjust']>()
      .mockResolvedValue(resolution('ADJUSTED')),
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
  policyApi.fetchPolicy.mockResolvedValue(samplePolicy);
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
    expect(screen.queryByText('샘플 데이터')).toBeNull();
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
    ).toBe('/backoffice/ops/reviews?status=APPROVED&reason=HIGH_AMOUNT&page=3');
    expect(
      screen.getByRole('link', { name: '이전 페이지' }).getAttribute('href'),
    ).toBe('/backoffice/ops/reviews?status=APPROVED&reason=HIGH_AMOUNT');
    fireEvent.change(screen.getByLabelText('검토 상태'), {
      target: { value: 'REJECTED' },
    });
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/backoffice/ops/reviews?status=REJECTED&reason=HIGH_AMOUNT',
    );
    fireEvent.change(screen.getByLabelText('검토 사유'), {
      target: { value: 'DFM_FAIL' },
    });
    expect(navigation.router.push).toHaveBeenLastCalledWith(
      '/backoffice/ops/reviews?status=APPROVED&reason=DFM_FAIL',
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
    // 이 건은 가격 없는 품목이 있어 승인할 수 없다. 조정(단가를 정함)과 반려는 누를 수 있다
    const disabled = (name: string) =>
      within(panel).getByRole<HTMLButtonElement>('button', { name }).disabled;
    expect(disabled('승인')).toBe(true);
    expect(disabled('품목 조정')).toBe(false);
    expect(disabled('반려')).toBe(false);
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
    view.navigate('/backoffice/ops/reviews?taskId=first');
    expect(
      within(selected()).getByText('검토 상세를 불러오는 중이에요'),
    ).toBeTruthy();
    await act(async () => {});
    const firstSignal = source.detail.mock.calls[0][1];
    view.navigate('/backoffice/ops/reviews?taskId=second');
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
    view.navigate('/backoffice/ops/reviews?taskId=second');
    expect(
      within(selected()).queryByRole('heading', { name: 'Q-first' }),
    ).toBeNull();
    await act(async () => {});
    const signal = source.detail.mock.calls[1][1];
    view.navigate('/backoffice/ops/reviews');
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
    view.navigate('/backoffice/ops/reviews?status=REJECTED');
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
    ).toBe('/backoffice/ops/reviews?status=ADJUSTED&reason=NEW_REASON');
    expect(screen.getByLabelText<HTMLSelectElement>('검토 사유').value).toBe(
      'NEW_REASON',
    );
    view.navigate('/backoffice/ops/reviews?reason=NEW_REASON');
    await screen.findByText('조건에 맞는 검토 건이 없어요');
    expect(
      screen.getByRole('link', { name: '필터 초기화' }).getAttribute('href'),
    ).toBe('/backoffice/ops/reviews');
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

const apiError = (status: number, code: string) =>
  new ApiError(status, code, '실패');
const refreshButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: '새로고침' });

describe('조회 실패 종류별 안내', () => {
  it('목록 403은 권한 안내만 보이고 다시 불러오기를 숨긴다', async () => {
    const source = sourceFor();
    source.list.mockRejectedValueOnce(apiError(403, 'FORBIDDEN'));
    open(source);
    const region = screen.getByRole('region', { name: '검토 목록' });
    expect((await within(region).findByRole('alert')).textContent).toContain(
      '이 화면을 볼 권한이 없어요',
    );
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('목록 401은 로그인 만료를 알리고 다시 불러올 수 있다', async () => {
    const source = sourceFor();
    source.list.mockRejectedValueOnce(apiError(401, 'LOGIN_REQUIRED'));
    open(source);
    const region = screen.getByRole('region', { name: '검토 목록' });
    expect((await within(region).findByRole('alert')).textContent).toContain(
      '로그인이 만료됐어요',
    );
    fireEvent.click(
      within(region).getByRole('button', { name: '다시 불러오기' }),
    );
    await reviewList();
    expect(source.list).toHaveBeenCalledTimes(2);
  });

  it('상세 404는 목록은 그대로 두고 선택 해제 링크를 보인다', async () => {
    navigation.search = '?status=OPEN&taskId=gone';
    const source = sourceFor();
    source.detail.mockRejectedValueOnce(apiError(404, 'NOT_FOUND'));
    open(source);
    const alert = await within(selected()).findByRole('alert');
    expect(alert.textContent).toContain('검토 건을 찾을 수 없어요');
    expect(await reviewList()).toBeTruthy();
    expect(
      within(selected()).queryByRole('button', { name: '다시 불러오기' }),
    ).toBeNull();
    for (const link of within(selected()).getAllByRole('link', {
      name: '선택 해제',
    })) {
      expect(link.getAttribute('href')).toBe('/backoffice/ops/reviews');
    }
  });

  it('상세 403은 목록과 독립적으로 권한 안내를 보인다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.detail.mockRejectedValueOnce(apiError(403, 'FORBIDDEN'));
    open(source);
    expect(
      (await within(selected()).findByRole('alert')).textContent,
    ).toContain('권한이 없어요');
    expect(await reviewList()).toBeTruthy();
  });

  it('서버 오류(500)와 네트워크 오류는 기본 문구로 다시 불러올 수 있다', async () => {
    const source = sourceFor();
    source.list
      .mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'))
      .mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR'));
    open(source);
    const region = screen.getByRole('region', { name: '검토 목록' });
    expect((await within(region).findByRole('alert')).textContent).toBe(
      '검토 목록을 불러오지 못했어요',
    );
    fireEvent.click(
      within(region).getByRole('button', { name: '다시 불러오기' }),
    );
    await act(async () => {});
    expect((await within(region).findByRole('alert')).textContent).toBe(
      '검토 목록을 불러오지 못했어요',
    );
  });
});

describe('승인·반려 처리 후 갱신', () => {
  // 가격이 모두 있어 승인할 수 있는 건
  const approvable = (id: string, patch: Partial<ReviewTaskDetail> = {}) =>
    detail(id, { items: [pricedItem()], ...patch });
  const sourceForProcessing = () => {
    const source = sourceFor();
    source.detail.mockImplementation(async (id) => approvable(id));
    return source;
  };
  const act1 = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name }));
  };

  it('승인하면 목록과 상세를 다시 조회하고 처리된 상태·결과를 보인다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceForProcessing();
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    await act1('승인');
    fireEvent.change(screen.getByLabelText(/운영자 메모/), {
      target: { value: '확인 완료' },
    });
    source.detail.mockResolvedValue(
      approvable('first', {
        status: 'APPROVED',
        resolvedAt: '2026-11-04T01:00:00Z',
        resolutionNote: '확인 완료',
      }),
    );
    source.list.mockResolvedValue(page([task('second')]));
    fireEvent.click(screen.getByRole('button', { name: '승인하기' }));

    await waitFor(() =>
      expect(source.approve).toHaveBeenCalledWith('first', {
        note: '확인 완료',
      }),
    );
    await within(selected()).findByText('운영자 메모 · 확인 완료');
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(source.detail).toHaveBeenCalledTimes(2);
    // 처리된 건은 선택된 채 결과가 남고, OPEN 목록에서는 빠진다
    const list = await reviewList();
    expect(within(list).queryByRole('link', { name: 'Q-first' })).toBeNull();
    expect(within(selected()).getByRole('status').textContent).toContain(
      '승인했어요',
    );
    expect(
      within(selected()).getByText(
        '이미 처리된 검토 건이라 다시 처리할 수 없어요.',
      ),
    ).toBeTruthy();
    expect(
      within(selected()).getByRole<HTMLButtonElement>('button', {
        name: '승인',
      }).disabled,
    ).toBe(true);
  });

  it('다른 운영자가 먼저 처리했다면(409) 안내하고 최신 상태로 바꾼다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceForProcessing();
    source.reject.mockRejectedValue(
      new ApiError(409, 'REVIEW_ALREADY_RESOLVED', '이미 처리됨'),
    );
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    await act1('반려');
    fireEvent.change(screen.getByLabelText(/반려 사유/), {
      target: { value: '사유' },
    });
    source.detail.mockResolvedValue(
      approvable('first', {
        status: 'REJECTED',
        rejectionReason: '다른 운영자의 사유',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '반려하기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await within(selected()).findByText('반려 사유 · 다른 운영자의 사유');
    expect(within(selected()).getByRole('status').textContent).toContain(
      '다른 운영자가 이미 처리한 검토 건이에요',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(source.detail).toHaveBeenCalledTimes(2);
  });

  it('처리 실패(네트워크)는 처리 여부를 확인하려고 화면을 다시 조회하고 대화상자에서 다시 시도하게 한다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceForProcessing();
    source.approve.mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', ''));
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    await act1('승인');
    fireEvent.click(screen.getByRole('button', { name: '승인하기' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      '서버에 연결할 수 없어요',
    );
    await waitFor(() => expect(source.detail).toHaveBeenCalledTimes(2));
    expect(source.list).toHaveBeenCalledTimes(2);
    // 아직 열린 건이면 대화상자와 입력이 그대로라 다시 시도할 수 있다
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '승인하기' })
        .disabled,
    ).toBe(false);
  });

  it('네트워크 오류였지만 실제로 처리됐다면 다시 조회해 대화상자를 닫고 처리된 상태를 보인다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceForProcessing();
    source.approve.mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', ''));
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    await act1('승인');
    source.detail.mockResolvedValue(
      approvable('first', {
        status: 'APPROVED',
        resolvedAt: '2026-11-04T01:00:00Z',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '승인하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(selected()).getByRole('status').textContent).toBe(
      '이미 처리된 검토 건이에요. 최신 상태를 불러왔어요.',
    );
    expect(
      within(selected()).getByText(
        '이미 처리된 검토 건이라 다시 처리할 수 없어요.',
      ),
    ).toBeTruthy();
  });
});

describe('품목 조정 후 갱신', () => {
  /** 정책(샘플)의 재질·두께·후공정으로 조정할 수 있는 건 */
  const adjustable = (id: string, patch: Partial<ReviewTaskDetail> = {}) =>
    detail(id, {
      items: [
        pricedItem({
          options: {
            materialCode: 'STD_GREY',
            layerHeightMm: 0.05,
            quantity: 10,
            finishCodes: ['BASIC', 'POLISH'],
            orientation: 'X_UP',
          },
          requestedFinishText: null,
        }),
      ],
      ...patch,
    });

  it('조정하면 바꾼 품목을 보내고 목록과 상세를 다시 조회해 결과를 보인다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.detail.mockImplementation(async (id) => adjustable(id));
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    fireEvent.click(await screen.findByRole('button', { name: '품목 조정' }));
    await screen.findByRole('list', { name: '조정할 품목' });
    fireEvent.change(screen.getByLabelText(/^수량/), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText(/조정 사유/), {
      target: { value: '수량을 맞췄어요' },
    });
    source.detail.mockResolvedValue(
      adjustable('first', {
        status: 'ADJUSTED',
        resolvedAt: '2026-11-04T01:00:00Z',
      }),
    );
    source.list.mockResolvedValue(page([task('second')]));
    fireEvent.click(screen.getByRole('button', { name: '조정하기' }));

    await waitFor(() =>
      expect(source.adjust).toHaveBeenCalledWith('first', {
        items: [
          {
            itemNo: 1,
            options: {
              materialCode: 'STD_GREY',
              quantity: 25,
              finishCodes: ['POLISH'],
              layerHeightMm: 0.05,
            },
          },
        ],
        reason: '수량을 맞췄어요',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(source.detail).toHaveBeenCalledTimes(2));
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(within(selected()).getByRole('status').textContent).toContain(
      '조정했어요',
    );
    expect(
      within(selected()).getByText(
        '이미 처리된 검토 건이라 다시 처리할 수 없어요.',
      ),
    ).toBeTruthy();
  });

  it('다른 운영자가 먼저 처리했다면(409) 안내하고 최신 상태로 바꾼다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.detail.mockImplementation(async (id) => adjustable(id));
    source.adjust.mockRejectedValue(
      new ApiError(409, 'REVIEW_ALREADY_RESOLVED', '이미 처리됨'),
    );
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    fireEvent.click(await screen.findByRole('button', { name: '품목 조정' }));
    await screen.findByRole('list', { name: '조정할 품목' });
    fireEvent.change(screen.getByLabelText(/^수량/), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText(/조정 사유/), {
      target: { value: '사유' },
    });
    source.detail.mockResolvedValue(
      adjustable('first', { status: 'ADJUSTED' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '조정하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(selected()).getByRole('status').textContent).toContain(
      '다른 운영자가 이미 처리한 검토 건',
    );
    expect(source.detail).toHaveBeenCalledTimes(2);
  });
});

describe('다른 운영자의 처리 반영 (다시 조회)', () => {
  it('새로고침은 앞 화면을 둔 채 목록과 상세를 다시 조회하고 응답이 오면 바꾼다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    open(source);
    await reviewList();
    await within(selected()).findByRole('heading', { name: 'Q-first' });
    expect(
      within(selected()).getByRole<HTMLButtonElement>('button', {
        name: '승인',
      }).disabled,
    ).toBe(true);

    const nextList = deferred<ReviewTaskPage>();
    const nextDetail = deferred<ReviewTaskDetail>();
    source.list.mockReturnValueOnce(nextList.promise);
    source.detail.mockReturnValueOnce(nextDetail.promise);
    fireEvent.click(refreshButton());

    // 진행 중에도 앞 내용을 지우거나 로딩 표시로 되돌리지 않는다
    expect(screen.getByRole('list', { name: '견적 검토 목록' })).toBeTruthy();
    expect(
      within(selected()).getByRole('heading', { name: 'Q-first' }),
    ).toBeTruthy();
    expect(screen.queryByText('검토 목록을 불러오는 중이에요')).toBeNull();
    expect(screen.queryByText('검토 상세를 불러오는 중이에요')).toBeNull();
    // 같은 요청을 겹쳐 보내지 못하게 막는다
    const busy = screen.getByRole<HTMLButtonElement>('button', {
      name: '불러오는 중',
    });
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      nextList.resolve(page([task('first', { status: 'APPROVED' })]));
      nextDetail.resolve(
        detail('first', {
          status: 'APPROVED',
          resolvedAt: '2026-11-03T02:00:00Z',
          resolutionNote: '다른 운영자가 처리했어요',
        }),
      );
    });
    const panel = selected();
    expect(panel.textContent).toContain(
      '운영자 메모 · 다른 운영자가 처리했어요',
    );
    expect(
      within(panel).getByText('이미 처리된 검토 건이라 다시 처리할 수 없어요.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('list', { name: '견적 검토 목록' }).textContent,
    ).not.toContain('second');
    expect(refreshButton().disabled).toBe(false);
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(source.detail).toHaveBeenCalledTimes(2);
  });

  it('다시 조회해도 상세가 다시 그려지지 않아 펼쳐 둔 항목이 유지된다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    source.detail.mockResolvedValueOnce(richDetail({ taskId: 'first' }));
    open(source);
    const summary = await within(selected()).findByText('응답 내용');
    const opened = summary.closest('details')!;
    // 접어 둔 AI 호출 기록 전체와 그 안의 응답 원문을 모두 펼쳐 둔다
    const section = within(selected())
      .getByRole('region', { name: 'AI 호출 기록' })
      .querySelector('details')!;
    section.open = true;
    opened.open = true;

    source.detail.mockResolvedValueOnce(
      richDetail({ taskId: 'first', resolutionNote: '갱신된 메모' }),
    );
    fireEvent.click(refreshButton());
    await act(async () => {});
    expect(selected().textContent).toContain('운영자 메모 · 갱신된 메모');
    const after = within(selected()).getByText('응답 내용').closest('details')!;
    // 같은 요소가 그대로 남아 있어야 편집 중인 입력도 지워지지 않는다
    expect(after).toBe(opened);
    expect(after.open).toBe(true);
    expect(
      within(selected())
        .getByRole('region', { name: 'AI 호출 기록' })
        .querySelector('details'),
    ).toBe(section);
    expect(section.open).toBe(true);
  });

  it('탭에 돌아오면 마지막 조회가 30초 이상 지났을 때만 조용히 다시 조회한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T03:00:00Z'));
    navigation.search = '?taskId=first';
    const source = sourceFor();
    open(source);
    await reviewList();
    await within(selected()).findByRole('heading', { name: 'Q-first' });

    vi.setSystemTime(Date.now() + REVIEW_REVALIDATE_AFTER_MS - 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(source.list).toHaveBeenCalledTimes(1);
    expect(source.detail).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(source.detail).toHaveBeenCalledTimes(2);
    // 조용한 갱신이라 로딩 표시를 거치지 않는다
    expect(screen.queryByText('검토 목록을 불러오는 중이에요')).toBeNull();

    // 방금 갱신했으니 바로 다시 돌아와도 더 부르지 않는다
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(source.list).toHaveBeenCalledTimes(2);
  });

  it('보이지 않는 탭에서는 오래됐어도 다시 조회하지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T03:00:00Z'));
    const source = sourceFor();
    open(source);
    await reviewList();
    vi.setSystemTime(Date.now() + REVIEW_REVALIDATE_AFTER_MS * 10);
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(source.list).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(source.list).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });

  it('다시 조회가 네트워크 오류로 실패하면 앞 내용을 유지하고 알린 뒤 다시 확인으로 복구한다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    open(source);
    await reviewList();
    await within(selected()).findByRole('heading', { name: 'Q-first' });

    source.list.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR'));
    source.detail.mockRejectedValueOnce(apiError(503, 'UNAVAILABLE'));
    fireEvent.click(refreshButton());
    const notice =
      await within(selected()).findByText(/최신 상태를 확인하지 못했어요/);
    expect(notice).toBeTruthy();
    // 지우지 않고 이전 내용을 계속 보여 준다
    expect(
      within(selected()).getByRole('heading', { name: 'Q-first' }),
    ).toBeTruthy();
    expect(screen.getByRole('list', { name: '견적 검토 목록' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(
      within(selected()).getByRole('button', { name: '다시 확인' }),
    );
    await act(async () => {});
    expect(
      within(selected()).queryByText(/최신 상태를 확인하지 못했어요/),
    ).toBeNull();
    expect(source.detail).toHaveBeenCalledTimes(3);
  });

  it('다시 조회에서 404나 403을 받으면 앞 내용을 믿지 않고 오류로 바꾼다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });

    source.detail.mockRejectedValueOnce(apiError(404, 'NOT_FOUND'));
    fireEvent.click(refreshButton());
    expect(
      (await within(selected()).findByRole('alert')).textContent,
    ).toContain('검토 건을 찾을 수 없어요');
    expect(
      within(selected()).queryByRole('heading', { name: 'Q-first' }),
    ).toBeNull();

    source.list.mockRejectedValueOnce(apiError(403, 'FORBIDDEN'));
    fireEvent.click(refreshButton());
    const region = screen.getByRole('region', { name: '검토 목록' });
    expect((await within(region).findByRole('alert')).textContent).toContain(
      '권한이 없어요',
    );
  });

  it('선택을 바꾸면 앞 건의 늦은 재조회 응답이 새 선택에 섞이지 않는다', async () => {
    navigation.search = '?taskId=first';
    const source = sourceFor();
    const view = open(source);
    await within(selected()).findByRole('heading', { name: 'Q-first' });

    const late = deferred<ReviewTaskDetail>();
    source.detail.mockReturnValueOnce(late.promise);
    fireEvent.click(refreshButton());
    await act(async () => {});
    const lateSignal = source.detail.mock.calls[1][1];
    view.navigate('/backoffice/ops/reviews?taskId=second');
    await within(selected()).findByRole('heading', { name: 'Q-second' });
    expect(lateSignal.aborted).toBe(true);

    await act(async () =>
      late.resolve(detail('first', { resolutionNote: '늦게 온 응답' })),
    );
    expect(selected().textContent).not.toContain('늦게 온 응답');
    expect(
      within(selected()).getByRole('heading', { name: 'Q-second' }),
    ).toBeTruthy();
  });

  it('선택이 없으면 새로고침은 목록만 다시 조회한다', async () => {
    const source = sourceFor();
    open(source);
    await reviewList();
    fireEvent.click(refreshButton());
    await act(async () => {});
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(source.detail).not.toHaveBeenCalled();
    expect(
      within(selected()).getByText('검토할 견적을 선택해주세요'),
    ).toBeTruthy();
  });
});

describe('검토 건 선택 시 스크롤', () => {
  const scrollIntoView = vi.fn();
  const media = (matches: boolean) =>
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches })),
    );
  beforeEach(() => {
    scrollIntoView.mockClear();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    });
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('나란한 화면에서는 스크롤하지 않는다(높이를 맞춰 처리 영역이 이미 보인다)', async () => {
    // 스크롤로 맞추면 새로고침 때 브라우저가 load 뒤 이전 위치(0)를 복원해 덮어쓴다
    media(false);
    navigation.search = '?taskId=first';
    const pending = deferred<ReviewTaskDetail>();
    const source = sourceFor();
    source.detail.mockReturnValueOnce(pending.promise);
    open(source);
    await reviewList();
    expect(scrollIntoView).not.toHaveBeenCalled();

    await act(async () => pending.resolve(detail('first')));
    fireEvent.click(refreshButton());
    await act(async () => {});
    expect(source.detail).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('쌓이는 화면에서는 선택 즉시 상세 맨 위로 맞추고 불러온 뒤 다시 움직이지 않는다', async () => {
    media(true);
    navigation.search = '?taskId=first';
    const pending = deferred<ReviewTaskDetail>();
    const source = sourceFor();
    source.detail.mockReturnValueOnce(pending.promise);
    open(source);
    await act(async () => {});
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'start',
      behavior: 'smooth',
    });

    await act(async () => pending.resolve(detail('first')));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('선택한 건이 없으면 어느 화면에서도 스크롤하지 않는다', async () => {
    for (const stacked of [true, false]) {
      media(stacked);
      const view = open(sourceFor());
      await reviewList();
      view.unmount();
    }
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
