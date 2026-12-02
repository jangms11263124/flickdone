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
import {
  dfmCheck,
  quoteSheetFixture,
  sheetItem,
} from '../utils/test-quote-sheet';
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

/**
 * jsdom은 배치를 하지 않는다: 휴대폰처럼 검사 카드 아래 '견적 금액'이 읽는 눈높이(256px)에 있고,
 * grown 글이 화면에 생기면 위 내용이 134px 길어져 그만큼 밀린다고 둔다
 */
function layoutSummary(grown: string) {
  const scrollBy = vi.fn();
  vi.stubGlobal('scrollBy', scrollBy);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      if (this.id !== 'quote-summary-title') return new DOMRect();
      const moved = this.ownerDocument.body.textContent?.includes(grown);
      return DOMRect.fromRect({
        x: 0,
        y: moved ? 390 : 256,
        width: window.innerWidth,
        height: 28,
      });
    },
  );
  return scrollBy;
}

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

    const heading = await screen.findByRole('heading', { name: /견적서 Q-1/ });
    expect(heading.closest('header')?.textContent).toBe('견적서 Q-1주문 가능');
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

  it('처음부터 주문 가능인 견적서와 반려 · 만료로 바뀐 화면에는 알림 카드가 없다', async () => {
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
      await screen.findByRole('heading', { name: '견적을 드릴 수 없어요' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '같은 파일로 다시 받기' }),
    ).toBeTruthy();
    expect(announced()).toContain('견적을 드릴 수 없어요');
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
      await screen.findByRole('heading', { name: '견적을 드릴 수 없어요' })
    ).closest('section');
    expect(within(notice!).getByText(reason)).toBeTruthy(); // NOSONAR S4325 오탐: 받는 쪽이 null을 받지 않아 지우면 TS2345
    expect(within(notice!).getByText('11월 8일 15:40')).toBeTruthy(); // NOSONAR S4325 오탐: 받는 쪽이 null을 받지 않아 지우면 TS2345
    expect(
      screen.queryByText('메일로 보낸 사유를 확인하고 새 견적을 받아주세요.'),
    ).toBeNull();
    expect(announced()).toContain(`견적을 드릴 수 없어요. 사유: ${reason}`);
  });

  it('기본 문구였다가 AI 설명 저장 신호를 받으면 불러오는 중 없이 같은 줄의 글만 바꾼다 (F2-04)', async () => {
    const DEFAULT_TEXT = '선택한 재질의 권장 벽 두께보다 얇아요.';
    const AI_TEXT =
      '선택한 재질의 권장 벽 두께보다 얇아요. 가장 얇은 벽은 0.45mm이고, 기준은 0.6mm 이상이에요.';
    const warned = (source: 'DEFAULT' | 'AI') =>
      quoteSheetFixture({
        items: [
          sheetItem(1),
          sheetItem(2, [
            dfmCheck({
              ruleCode: 'MIN_WALL',
              measured: 0.45,
              threshold: 0.6,
              explanation: source === 'AI' ? AI_TEXT : DEFAULT_TEXT,
              explanationSource: source,
            }),
          ]),
        ],
      });
    // 품목 목록과 상세가 나란히 놓이는 넓은 화면
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const api = server(warned('DEFAULT'));
    render(<QuoteSheet />);
    // 고객이 경고가 있는 2번 품목을 골라 읽고 있다
    fireEvent.click(
      await screen.findByRole('button', { name: /02 part-2\.stl/ }),
    );
    const row = (await screen.findByText(DEFAULT_TEXT)).closest('li');
    expect(row).not.toBeNull();
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    const before = announced();
    // 다시 읽는 동안 본문이 '불러오는 중'으로 바뀌었다 돌아오면(깜빡임) 기록한다
    const loadingSeen = vi.fn();
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes('견적서를 불러오는 중이에요'))
        loadingSeen();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    api.change(warned('AI'));

    await waitFor(() =>
      expect(row?.textContent).toContain('기준은 0.6mm 이상이에요.'),
    );
    observer.disconnect();
    // 같은 줄(DOM)을 그대로 두고 글만 바꾼다. 고른 품목도 그대로다
    expect(row?.isConnected).toBe(true);
    // 출처는 따로 표시하지 않는다(AI는 사람이 써 둔 문장 중에서 고른다, docs/ui-rules.md 5.10)
    expect(screen.queryByText(/AI/)).toBeNull();
    expect(loadingSeen).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: '02 part-2.stl', level: 2 }),
    ).toBeTruthy();
    // 고객이 한 일도, 상태가 바뀐 것도 아니라 화면 읽기 프로그램에 따로 알리지 않는다
    expect(announced()).toEqual(before);
  });

  const AI_ADVICE = '서포트와 표면 후처리 방법을 운영자와 확인해 주세요.';
  const withExplanation = (
    source: 'DEFAULT' | 'AI',
    patch: Partial<Quote> = {},
  ) =>
    quoteSheetFixture({
      items: [
        sheetItem(1, [
          dfmCheck({
            explanation:
              source === 'AI'
                ? `자국이 남아요. ${AI_ADVICE}`
                : '자국이 남아요.',
            explanationSource: source,
          }),
        ]),
      ],
      ...patch,
    });

  it('설명이 AI 문구로 바뀌어 위 검사 카드가 길어져도 읽던 글(견적 금액)을 같은 화면 위치에 둔다', async () => {
    const scrollBy = layoutSummary(AI_ADVICE);
    const api = server(withExplanation('DEFAULT'));
    render(<QuoteSheet />);
    await screen.findByText('자국이 남아요.');
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(2));
    expect(scrollBy).not.toHaveBeenCalled();

    api.change(withExplanation('AI'));

    await waitFor(() => expect(document.body.textContent).toContain(AI_ADVICE));
    expect(scrollBy).toHaveBeenCalledWith(0, 134);
    vi.restoreAllMocks();
  });

  it('06에서 펼친 검토 이유가 AI 문구로 바뀌어도 펼친 채 같은 줄의 글만 바꾸고, 아래에서 읽던 버튼을 같은 화면 위치에 둔다', async () => {
    const WALL_AI =
      '보강한 파일로 다시 받으면 운영자 확인 없이 견적을 받을 수 있어요.';
    const failed = (source: 'DEFAULT' | 'AI'): Quote => ({
      ...inReview(),
      items: [
        sheetItem(1),
        {
          ...sheetItem(2),
          dfm: {
            verdict: 'FAIL',
            checks: [
              dfmCheck({
                ruleCode: 'MIN_WALL',
                verdict: 'FAIL',
                measured: 0.35,
                threshold: 0.4,
                explanation:
                  source === 'AI'
                    ? `벽이 너무 얇아요. ${WALL_AI}`
                    : '벽이 너무 얇아요.',
                explanationSource: source,
              }),
            ],
          },
        },
      ],
    });
    // 휴대폰처럼 품목 아래 '내 견적 보기'가 읽는 눈높이(256px)에 있고, 설명이 길어지면 134px 밀린다고 둔다
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        if (this.tagName !== 'A' || this.textContent !== '내 견적 보기')
          return new DOMRect();
        const moved = this.ownerDocument.body.textContent?.includes(WALL_AI);
        return DOMRect.fromRect({
          x: 0,
          y: moved ? 390 : 256,
          width: window.innerWidth,
          height: 48,
        });
      },
    );
    const api = server(failed('DEFAULT'));
    render(<QuoteSheet />);
    const button = await screen.findByRole('button', {
      name: '검토 이유 보기',
    });
    fireEvent.click(button);
    const issue = within(
      screen.getByRole('list', { name: '검토 이유' }),
    ).getByRole('listitem');
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    await waitFor(() => expect(countCalls(api.calls, GET)).toBe(2));

    api.change(failed('AI'));

    await waitFor(() => expect(issue.textContent).toContain(WALL_AI));
    expect(issue.isConnected).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(scrollBy).toHaveBeenCalledWith(0, 134);
    vi.restoreAllMocks();
  });

  it('만료처럼 상태가 바뀐 신호에는 읽던 위치를 되돌리지 않는다 (AI 설명이 바뀐 때만)', async () => {
    const scrollBy = layoutSummary(EXPIRED_NOTICE);
    const api = server(withExplanation('DEFAULT'));
    render(<QuoteSheet />);
    await screen.findByText('자국이 남아요.');
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(withExplanation('AI', { status: 'EXPIRED' }));

    expect(await screen.findByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(scrollBy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('05 견적서에서 만료 신호를 받으면 만료 상태로 다시 그린다', async () => {
    const api = server(approved());
    render(<QuoteSheet />);
    await screen.findByRole('link', { name: '주문하기' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    const head = () =>
      screen.getByRole('heading', { level: 1 }).closest('header')?.textContent;
    expect(head()).toBe('견적서 Q-1주문 가능');

    api.change(quoteSheetFixture({ status: 'EXPIRED' }));

    expect(await screen.findByText(EXPIRED_NOTICE)).toBeTruthy();
    expect(head()).toBe('견적서 Q-1만료');
    expect(screen.queryByRole('link', { name: '주문하기' })).toBeNull();
    expect(screen.getByRole('link', { name: '새 견적 받기' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 바꾸기' })).toBeNull();
    expect(announced()).toContain('주문 기한이 지났어요');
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
      within(locked).getByRole('heading', { name: '주문 기한이 지났어요' }),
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

  it('주문한 견적은 제목줄에 견적번호와 상태(주문 완료)만 쓴다', async () => {
    server(quoteSheetFixture({ status: 'ACCEPTED', revisionNo: 2 }));
    render(<QuoteSheet />);
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.closest('header')?.textContent).toBe('견적서 Q-1주문 완료');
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

  it('금액 카드가 옆에 놓이는 넓은 화면은 아래 바 없이 카드 안에 버튼 · 알림을 두고, 알림을 닫으면 카드 안으로 포커스를 옮긴다', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const api = server(inReview());
    render(<QuoteSheet />);
    await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' });
    await waitFor(() => expect(api.open('quotes')).toBe(1));

    api.change(approved());

    const card = await screen.findByRole('complementary', {
      name: '견적 금액',
    });
    expect(document.querySelector('footer')).toBeNull();
    expect(
      within(card).getByRole('link', { name: '주문하기' }).getAttribute('href'),
    ).toBe('/quotes/Q-1/order');
    const notice = within(card).getByRole('region', {
      name: '운영자 확인이 끝났어요',
    });
    fireEvent.click(within(notice).getByRole('button', { name: '알림 닫기' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(card).getByRole('button', { name: '조건 바꾸기' }),
      ),
    );
  });

  it('화면을 떠나면 연결을 닫는다', async () => {
    const api = server(inReview());
    const view = render(<QuoteSheet />);
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    view.unmount();
    await waitFor(() => expect(api.open('quotes')).toBe(0));
  });
});
