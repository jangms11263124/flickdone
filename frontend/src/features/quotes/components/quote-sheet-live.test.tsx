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
import { setAccessToken } from '@/lib/api';
import { apiError, countCalls, json } from '@/lib/api/test-backend';
import { sseBackend } from '@/lib/api/test-sse';
import type { QuoteSheet as Quote } from '../api/quote-sheet-api';
import { catalog } from '../utils/test-interpret';
import { quoteSheetFixture, sheetItem } from '../utils/test-quote-sheet';
import { EXPIRED_NOTICE } from '../utils/quote-sheet';
import { QuoteSheet } from './quote-sheet';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1',
}));

const GET = 'GET /api/v1/quotes/Q-1';
const EVENTS = 'GET /api/v1/quotes/Q-1/events';

/** 운영자가 확인하는 2차 견적 (품목 2개 중 2번이 검토 대상) */
const inReview = (): Quote =>
  quoteSheetFixture({
    status: 'IN_REVIEW',
    expiresAt: null,
    items: [sheetItem(1), sheetItem(2)],
    review: {
      message: '운영자가 확인 중입니다.',
      expectedReplyAt: '2026-11-08T09:00:00Z',
      reviewItemNos: [2],
    },
  });

/** 검토가 끝난 견적. 조정이면 다음 차수로 오고, 반려면 유효기간 없이 온다 */
const approved = (revisionNo = 2): Quote =>
  quoteSheetFixture({ revisionNo, items: [sheetItem(1), sheetItem(2)] });
const rejected = (): Quote =>
  quoteSheetFixture({
    status: 'REJECTED',
    expiresAt: null,
    items: [sheetItem(1), sheetItem(2)],
  });

/** GET /quotes/Q-1이 지금 돌려줄 견적을 바꿔 가며 쓰는 가짜 서버 */
function server(first: Quote) {
  let current = first;
  const backend = sseBackend({
    [GET]: () => json(200, current),
    'GET /api/v1/materials': () => json(200, { items: catalog.materials }),
    'GET /api/v1/finishes': () => json(200, { items: catalog.finishes }),
  });
  return {
    ...backend,
    /** 운영자 · 만료 작업이 견적을 바꾸고 신호를 보낸다 */
    change(next: Quote) {
      current = next;
      act(() => backend.push('QUOTE_UPDATED'));
    },
  };
}

const announced = () =>
  screen.getAllByRole('status').map((status) => status.textContent);

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('QuoteSheet 견적 변경 신호 (docs/api.md 5장 GET /quotes/{quoteNo}/events)', () => {
  it('06 검토 중에 승인 신호를 받으면 다시 읽어 05 견적서로 바뀌고, 화면 읽기 프로그램에 알린다', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    // 연결이 열리면 그사이 놓친 신호를 메우게 한 번 다시 읽는다
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(2));

    api.change(approved());

    expect(await screen.findByRole('link', { name: '주문하기' })).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeNull();
    expect(screen.getByRole('list', { name: '견적 단계' })).toBeTruthy();
    expect(announced()).toContain('운영자 확인이 끝났어요');
    // 견적 도착(05)에서도 만료 신호를 받게 연결은 그대로 둔다
    expect(api.open('quotes')).toBe(1);
    expect(countCalls(api.calls, EVENTS)).toBe(1);
  });

  it('조정되어 다음 차수가 오면 그 차수로 그린다', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(approved(3));

    expect(await screen.findByText(/3차 견적/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '주문하기' })).toBeTruthy();
    expect(announced()).toContain('운영자 확인이 끝났어요');
  });

  it('승인으로 바뀌면 아래 바 위에 알림 카드를 띄우고, 닫으면 아래 바로 포커스를 옮긴다 (docs/ui-rules.md 5.8)', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(approved());

    const notice = await screen.findByRole('region', {
      name: '운영자 확인이 끝났어요',
    });
    expect(notice.closest('footer')).toBeTruthy();
    expect(
      within(notice).getByText('견적을 확인하고 주문해주세요'),
    ).toBeTruthy();
    const close = within(notice).getByRole('button', { name: '알림 닫기' });
    close.focus();
    fireEvent.click(close);

    expect(
      screen.queryByRole('region', { name: '운영자 확인이 끝났어요' }),
    ).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '조건 바꾸기' }),
      ),
    );
  });

  it('처음부터 견적 도착인 견적서와 반려 · 만료로 바뀐 화면에는 알림 카드가 없다', async () => {
    const api = server(approved());
    render(<QuoteSheet />);
    await screen.findByRole('link', { name: '주문하기' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    expect(
      screen.queryByRole('region', { name: '운영자 확인이 끝났어요' }),
    ).toBeNull();

    api.change(quoteSheetFixture({ status: 'EXPIRED' }));
    await screen.findByText(EXPIRED_NOTICE);
    expect(
      screen.queryByRole('region', { name: '운영자 확인이 끝났어요' }),
    ).toBeNull();
  });

  it('06 검토 중에 반려 신호를 받으면 06-2 반려 안내로 바뀌고 연결을 닫는다', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(rejected());

    expect(
      await screen.findByRole('heading', { name: '견적이 반려됐어요' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '같은 파일로 다시 받기' }),
    ).toBeTruthy();
    expect(announced()).toContain('견적이 반려됐어요');
    await waitFor(() => expect(api.open('quotes')).toBe(0));
  });

  it('반려 신호로 바뀌면 운영자가 적은 사유 · 회신 시각이 바로 보이고, 화면 읽기 프로그램이 사유까지 읽는다', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    const reason = '두께 0.3mm 벽은 출력 중 부러져요.';
    api.change({
      ...rejected(),
      rejection: { reason, rejectedAt: '2026-11-08T06:40:00Z' },
    });

    const notice = (
      await screen.findByRole('heading', { name: '견적이 반려됐어요' })
    ).closest('section');
    expect(within(notice!).getByText(reason)).toBeTruthy();
    expect(within(notice!).getByText('2026-11-08 15:40')).toBeTruthy();
    expect(
      screen.queryByText(
        '메일로 보낸 반려 사유를 확인하고 새 견적을 받아주세요.',
      ),
    ).toBeNull();
    expect(announced()).toContain(`견적이 반려됐어요. 반려 사유: ${reason}`);
  });

  it('05 견적서에서 만료 신호를 받으면 만료 상태로 다시 그린다', async () => {
    const api = server(approved());
    render(<QuoteSheet />);
    await screen.findByRole('link', { name: '주문하기' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(quoteSheetFixture({ status: 'EXPIRED' }));

    expect(await screen.findByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(screen.queryByRole('link', { name: '주문하기' })).toBeNull();
    expect(screen.getByRole('link', { name: '새 견적 받기' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 바꾸기' })).toBeNull();
    expect(announced()).toContain('유효기간이 지났어요');
    await waitFor(() => expect(api.open('quotes')).toBe(0));
  });

  it('조건 바꾸기를 연 채 만료되면 대화상자가 닫히지 않고 만료 안내로 바뀐다', async () => {
    const api = server(approved());
    render(<QuoteSheet />);
    fireEvent.click(await screen.findByRole('button', { name: '조건 바꾸기' }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(quoteSheetFixture({ status: 'EXPIRED' }));

    const locked = await screen.findByRole('alertdialog');
    expect(
      within(locked).getByRole('heading', { name: '유효기간이 지났어요' }),
    ).toBeTruthy();
  });

  it('누르던 버튼이 바뀐 화면에서 사라지면 새 화면의 첫 누를 곳으로 포커스를 옮긴다', async () => {
    const api = server(inReview());
    render(<QuoteSheet />);
    const myQuotes = await screen.findByRole('link', { name: '내 견적 보기' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    myQuotes.focus();

    api.change(approved());

    await screen.findByRole('link', { name: '주문하기' });
    expect(myQuotes.isConnected).toBe(false);
    // 05 본문의 첫 누를 곳은 품목 목록의 첫 품목
    const [firstItem] = within(
      screen.getByRole('region', { name: /품목/ }),
    ).getAllByRole('button');
    await waitFor(() => expect(document.activeElement).toBe(firstItem));
  });

  it.each([
    ['반려', rejected()],
    ['만료', quoteSheetFixture({ status: 'EXPIRED' })],
    ['주문함', quoteSheetFixture({ status: 'ACCEPTED' })],
  ])('더 바뀌지 않는 견적(%s)은 신호를 열지 않는다', async (_, quote) => {
    const api = server(quote);
    render(<QuoteSheet />);
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(countCalls(api.calls, EVENTS)).toBe(0);
  });

  it('신호 연결이 404면 다시 열지 않고, 보던 화면은 그대로 둔다', async () => {
    const api = sseBackend({
      [GET]: () => json(200, inReview()),
      [EVENTS]: () => apiError(404, 'NOT_FOUND'),
    });
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(countCalls(api.calls, EVENTS)).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(countCalls(api.calls, EVENTS)).toBe(1);
    expect(countCalls(api.calls, GET)).toBe(1);
    expect(
      screen.getByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
  });

  it('신호를 받아 다시 읽지 못하면 보이던 화면을 그대로 둔다', async () => {
    let fail = false;
    const api = sseBackend({
      [GET]: () =>
        fail ? apiError(503, 'SERVICE_UNAVAILABLE') : json(200, inReview()),
    });
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(2));

    fail = true;
    act(() => api.push('QUOTE_UPDATED'));
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(3));

    expect(
      screen.getByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('화면을 떠나면 연결을 닫는다', async () => {
    const api = server(inReview());
    const view = render(<QuoteSheet />);
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    view.unmount();
    await waitFor(() => expect(api.open('quotes')).toBe(0));
  });
});
