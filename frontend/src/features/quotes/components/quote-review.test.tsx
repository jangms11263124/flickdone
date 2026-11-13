// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCurrentNavSection } from '@/components/layout/nav-section-store';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import type {
  DfmCheck,
  QuoteSheet as Quote,
  QuoteSheetItem,
} from '../api/quote-sheet-api';
import {
  dfmCheck,
  quoteSheetFixture,
  sheetItem,
} from '../utils/test-quote-sheet';
import { QuoteReview } from './quote-review';
import { QuoteSheet } from './quote-sheet';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1',
}));

/** 검토 중인 견적. 품목 3개 중 reviewItemNos만 검토 대상 */
function inReview(
  reviewItemNos: number[],
  expectedReplyAt: string | null = '2026-10-21T09:00:00Z',
): Quote {
  return quoteSheetFixture({
    status: 'IN_REVIEW',
    expiresAt: null,
    items: [sheetItem(1), sheetItem(2), sheetItem(3)],
    review: {
      message: '운영자가 확인 중입니다.',
      expectedReplyAt,
      reviewItemNos,
    },
  });
}

/** 견적 품목 목록 (진행 상황 타임라인과 나눈다) */
const itemList = () => screen.getByRole('list', { name: /견적 품목/ });
const rows = () => within(itemList()).getAllByRole('listitem');

// 예상 회신(2026-10-21 18:00 KST) 전으로 시계를 고정한다. 타이머는 진짜로 두어 비동기 기다림은 그대로 돈다
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date'],
    now: Date.parse('2026-10-20T00:00:00Z'),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  push.mockClear();
});

/** 반려된 견적. 품목 2개 */
const rejectedQuote = () =>
  quoteSheetFixture({
    status: 'REJECTED',
    expiresAt: null,
    items: [sheetItem(1), sheetItem(2)],
  });

const CREATE = 'POST /api/v1/quotes';
const requoteButton = () =>
  screen.getByRole('button', { name: '같은 파일로 다시 받기' });

/** 상태 배지. 상태는 안내 글로도 알리므로 아이콘 없이 글자만 */
const statusBadge = (label: string) => {
  // 진행 상황의 '반려' 단계와 나눈다
  const badge = screen.getByText(label, { selector: '[data-slot="badge"]' });
  expect(badge.querySelector('svg')).toBeNull();
  return badge;
};

describe('QuoteReview', () => {
  it('검토 중이면 "견적 요청" 제목줄 · 운영자 확인 안내 · 예상 회신 시점과 검토 대상 품목을 보여 준다', () => {
    render(<QuoteReview quote={inReview([2])} names={null} />);

    expect(
      screen.getByRole('heading', { level: 1, name: '견적 요청 Q-1' }),
    ).toBeTruthy();
    statusBadge('검토 중');
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: '운영자가 확인하고 있어요',
      }),
    ).toBeTruthy();
    expect(screen.getByText('확인이 끝나면 메일로 알려드릴게요.')).toBeTruthy();
    // 정상적인 기다림이라 경고색이 아니라 진행 중과 같은 파랑 (아래 검토 대상 줄의 경고색과 나뉜다)
    expect(
      screen.getByRole('region', { name: '운영자가 확인하고 있어요' })
        .className,
    ).toContain('bg-info-bg');
    expect(
      screen.getByText('10월 21일 (수) 18:00까지').parentElement?.textContent,
    ).toBe('예상 회신 10월 21일 (수) 18:00까지');
    expect(
      screen.getByText('검토 대상 품목이 있어 견적 전체를 함께 확인해요.'),
    ).toBeTruthy();
    expect(rows().map((row) => row.hasAttribute('data-review-target'))).toEqual(
      [false, true, false],
    );
    expect(within(rows()[1]).getByText('검토 대상')).toBeTruthy();
    expect(screen.getAllByText('검토 대상')).toHaveLength(1);
    // 장식 아이콘 없이 글자만 (docs/screens.md 5장 19번)
    expect(rows()[1].querySelector('svg')).toBeNull();
  });

  it('검토 대상 품목이 비어 있으면 견적 전체가 검토 대상이라고 안내한다', () => {
    render(<QuoteReview quote={inReview([])} names={null} />);

    expect(screen.getByText('견적 전체를 확인하고 있어요.')).toBeTruthy();
    expect(screen.queryByText('검토 대상')).toBeNull();
    expect(rows()).toHaveLength(3);
  });

  it('예상 회신 시각이 지났으면 지난 시각 대신 늦어진다고 알린다', () => {
    vi.setSystemTime(Date.parse('2026-10-22T00:00:00Z'));
    render(<QuoteReview quote={inReview([1])} names={null} />);

    expect(screen.queryByText(/예상 회신/)).toBeNull();
    expect(screen.queryByText(/18:00까지/)).toBeNull();
    const region = screen.getByRole('region', {
      name: '운영자가 확인하고 있어요',
    });
    expect(within(region).getByText('예상보다 늦어지고 있어요.')).toBeTruthy();
    expect(
      within(region).getByText('확인이 끝나면 메일로 알려드릴게요.'),
    ).toBeTruthy();
  });

  it('화면을 띄워 둔 채 예상 회신 시각이 지나면 늦어진다는 안내로 바꾼다', () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      now: Date.parse('2026-10-21T08:59:00Z'),
    });
    render(<QuoteReview quote={inReview([1])} names={null} />);
    expect(screen.getByText('10월 21일 (수) 18:00까지')).toBeTruthy();

    act(() => vi.advanceTimersByTime(59_000));
    expect(screen.getByText('10월 21일 (수) 18:00까지')).toBeTruthy();

    act(() => vi.advanceTimersByTime(1_001));
    expect(screen.queryByText('10월 21일 (수) 18:00까지')).toBeNull();
    expect(screen.getByText('예상보다 늦어지고 있어요.')).toBeTruthy();
  });

  it('예상 회신 시점이 없으면 그 줄을 뺀다', () => {
    render(<QuoteReview quote={inReview([1], null)} names={null} />);

    expect(screen.queryByText(/예상 회신/)).toBeNull();
  });

  it('검토 중에는 품목 아래에 내 견적 보기 · 새 견적 받기를 두고, 기다리는 중이라 둘 다 보조 버튼이다', () => {
    render(<QuoteReview quote={inReview([2])} names={null} />);

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      '내 견적 보기',
      '새 견적 받기',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/quotes',
      '/quote/new',
    ]);
    for (const link of links) {
      expect(link.getAttribute('class')).not.toContain('bg-primary');
    }
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    // 읽는 순서: 안내 → 품목 → 버튼
    expect(
      itemList().compareDocumentPosition(links[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('반려되면 반려 안내와 고친 파일 올리기(주 버튼)를 보여 주고, 검토 정보는 보이지 않는다', () => {
    render(<QuoteReview quote={rejectedQuote()} names={null} />);

    statusBadge('견적 불가');
    expect(
      screen.getByRole('heading', { level: 2, name: '견적을 드릴 수 없어요' }),
    ).toBeTruthy();
    expect(
      screen.getByText('메일로 보낸 사유를 확인하고 새 견적을 받아주세요.'),
    ).toBeTruthy();
    const upload = screen.getByRole('link', { name: '고친 파일 올리기' });
    expect(upload.getAttribute('href')).toBe('/quote/new');
    expect(screen.queryByText(/예상 회신/)).toBeNull();
    expect(screen.queryByText('검토 대상')).toBeNull();
    expect(rows()).toHaveLength(2);
    // 반려 사유는 보통 파일을 고쳐 올리라는 것이라 주 버튼은 고친 파일 올리기 하나, 같은 파일로 다시 받기는 보조
    expect(upload.getAttribute('class')).toContain('bg-primary');
    expect(requoteButton().getAttribute('class')).not.toContain('bg-primary');
    // 같은 곳으로 가는 새 견적 받기는 두지 않는다
    expect(screen.queryByRole('link', { name: '새 견적 받기' })).toBeNull();
    // 할 일(다시 받기)은 사유 바로 아래, 진행 상황보다 앞이다(휴대폰에서 접힌 선 아래로 밀리지 않게)
    const timeline = screen.getByRole('heading', { name: '진행 상황' });
    expect(
      upload.compareDocumentPosition(timeline) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('첫 견적이면 제목줄 아래에 1차 견적을 쓰지 않는다', () => {
    render(
      <QuoteReview
        quote={{ ...rejectedQuote(), revisionNo: 1 }}
        names={null}
      />,
    );
    expect(screen.queryByText(/차 견적/)).toBeNull();
  });

  it('반려 사유가 오면 안내 상자에 사유와 회신 시각을 보이고, 메일 안내는 뺀다', () => {
    const reason = '두께 0.3mm 벽은 출력 중 부러져요.';
    render(
      <QuoteReview
        quote={{
          ...rejectedQuote(),
          rejection: { reason, rejectedAt: '2026-10-21T06:40:00Z' },
        }}
        names={null}
      />,
    );

    const notice = screen.getByRole('region', {
      name: '견적을 드릴 수 없어요',
    });
    // 읽는 순서: 제목 → '반려 사유' → 사유 → 회신 시각
    expect(
      within(notice)
        .getAllByText(/./, { selector: 'h2, p' })
        .map((el) => el.textContent),
    ).toEqual([
      '견적을 드릴 수 없어요',
      '사유',
      reason,
      '회신 10월 21일 15:40',
    ]);
    expect(
      within(notice).getByText('10월 21일 15:40').getAttribute('dateTime'),
    ).toBe('2026-10-21T06:40:00Z');
    expect(screen.queryByText(/메일로 보낸 사유/)).toBeNull();
  });

  it('긴 사유는 줄이지 않고 운영자가 적은 줄바꿈대로 다 보이며, 긴 낱말도 상자 안에서 줄을 바꾼다', () => {
    const reason = `${'얇은 벽을 보강해주세요. '.repeat(80)}\n\nhttps://flickdone.co.kr/guide/${'a'.repeat(200)}`;
    render(
      <QuoteReview
        quote={{
          ...rejectedQuote(),
          rejection: { reason, rejectedAt: '2026-10-21T06:40:00Z' },
        }}
        names={null}
      />,
    );

    const text = screen.getByText(
      (_, el) => el?.tagName === 'P' && el.textContent === reason,
    );
    expect(text.className).toContain('whitespace-pre-line');
    expect(text.className).toContain('wrap-anywhere');
    expect(text.className).not.toMatch(/truncate|line-clamp/);
  });

  it('사유 없이 반려돼도 회신 시각은 진행 시각에서 가져와 보인다', () => {
    render(
      <QuoteReview
        quote={{
          ...rejectedQuote(),
          timeline: {
            ...rejectedQuote().timeline,
            reviewRequestedAt: '2026-10-20T02:01:00Z',
            repliedAt: '2026-10-21T06:40:00Z',
          },
        }}
        names={null}
      />,
    );

    const notice = screen.getByRole('region', {
      name: '견적을 드릴 수 없어요',
    });
    expect(
      within(notice).getByText(
        '메일로 보낸 사유를 확인하고 새 견적을 받아주세요.',
      ),
    ).toBeTruthy();
    expect(within(notice).getByText('10월 21일 15:40')).toBeTruthy();
  });

  it('검토 중이면 진행 상황에 단계별 시각을 넣고, 값이 없는 단계는 시각 없이 둔다', () => {
    render(
      <QuoteReview
        quote={{
          ...inReview([2]),
          timeline: {
            receivedAt: '2026-10-20T01:58:00Z',
            interpretedAt: null,
            dfmCheckedAt: '2026-10-20T02:01:00Z',
            reviewRequestedAt: '2026-10-20T02:01:00Z',
            repliedAt: null,
          },
        }}
        names={null}
      />,
    );

    const steps = within(
      screen.getByRole('list', { name: '진행 상황' }),
    ).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      '파일 접수10월 20일 10:58',
      'AI 해석',
      '제작 가능 여부 검사10월 20일 11:01',
      '운영자 확인10월 20일 11:01진행 중',
      '회신예정',
    ]);
    expect(steps.map((step) => step.getAttribute('aria-current'))).toEqual([
      null,
      null,
      null,
      'step',
      null,
    ]);
    // 진행 상황은 안내 다음, 품목 앞
    expect(
      screen
        .getByRole('list', { name: '진행 상황' })
        .compareDocumentPosition(itemList()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('반려되면 진행 상황의 마지막 단계가 반려 시각을 단 지금 단계다', () => {
    render(
      <QuoteReview
        quote={{
          ...rejectedQuote(),
          rejection: { reason: '사유', rejectedAt: '2026-10-21T06:40:00Z' },
          timeline: {
            receivedAt: '2026-10-20T01:58:00Z',
            interpretedAt: '2026-10-20T01:59:00Z',
            dfmCheckedAt: '2026-10-20T02:01:00Z',
            reviewRequestedAt: '2026-10-20T02:01:00Z',
            repliedAt: '2026-10-21T06:40:00Z',
          },
        }}
        names={null}
      />,
    );

    const steps = within(
      screen.getByRole('list', { name: '진행 상황' }),
    ).getAllByRole('listitem');
    expect(steps.at(-1)?.textContent).toBe('견적 불가10월 21일 15:40');
    expect(steps.at(-1)?.getAttribute('aria-current')).toBe('step');
    expect(steps[3].textContent).toBe('운영자 확인10월 20일 11:01');
  });

  it('같은 파일로 다시 받으면 파일과 조건으로 새 견적을 만들고 02 제작 조건으로 간다', async () => {
    const calls = fakeBackend({
      [CREATE]: () => json(201, { quoteNo: 'Q-NEW', status: 'DRAFT' }),
    });
    render(<QuoteReview quote={rejectedQuote()} names={null} />);

    fireEvent.click(requoteButton());

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith('/quotes/Q-NEW/edit'),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({
      items: [1, 2].map((itemNo) => ({
        fileId: `fil_${itemNo}`,
        materialCode: 'STD_GREY',
        quantity: 10,
        finishCodes: [],
        layerHeightMm: 0.1,
      })),
    });
  });

  it('조건을 받지 않으면(400) 파일만 담아 다시 만든다', async () => {
    const answers = [
      () => apiError(400, 'VALIDATION_FAILED'),
      () => json(201, { quoteNo: 'Q-NEW', status: 'DRAFT' }),
    ];
    const calls = fakeBackend({ [CREATE]: () => answers.shift()!() });
    render(<QuoteReview quote={rejectedQuote()} names={null} />);

    fireEvent.click(requoteButton());

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith('/quotes/Q-NEW/edit'),
    );
    expect(calls.map((call) => call.body)).toEqual([
      {
        items: [1, 2].map((itemNo) =>
          expect.objectContaining({
            fileId: `fil_${itemNo}`,
            materialCode: 'STD_GREY',
          }),
        ),
      },
      { items: [{ fileId: 'fil_1' }, { fileId: 'fil_2' }] },
    ]);
  });

  it('만드는 동안 화면을 떠났으면 새 견적으로 옮기지 않는다', async () => {
    let answer: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [CREATE]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const view = render(<QuoteReview quote={rejectedQuote()} names={null} />);

    fireEvent.click(requoteButton());
    await waitFor(() => expect(calls).toHaveLength(1));
    view.unmount();
    answer(json(201, { quoteNo: 'Q-NEW', status: 'DRAFT' }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(push).not.toHaveBeenCalled();
  });

  it('파일이 지워져 만들 수 없으면 알리고 다시 누를 수 있다', async () => {
    const calls = fakeBackend({
      [CREATE]: () => apiError(410, 'FILE_DELETED'),
    });
    render(<QuoteReview quote={rejectedQuote()} names={null} />);

    fireEvent.click(requoteButton());

    expect((await screen.findByRole('alert')).textContent).toBe(
      '견적에 넣을 수 없는 파일이 있어요. 파일을 다시 올려주세요.',
    );
    expect(calls).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
    // 실패하면 버튼 잠금이 풀린다
    await waitFor(() =>
      expect(requoteButton().hasAttribute('disabled')).toBe(false),
    );
  });

  it('긴 파일 이름은 가운데를 줄여 확장자를 남기고, 화면 읽기 프로그램은 전체 이름을 읽는다', () => {
    const name = 'housing_top_very_long_file_name_rev12_final.obj';
    const long = { ...sheetItem(2), file: { fileId: 'fil_2', name } };
    render(
      <QuoteReview
        quote={quoteSheetFixture({
          status: 'REJECTED',
          expiresAt: null,
          items: [long],
        })}
        names={null}
      />,
    );

    const title = within(rows()[0]).getByText(`02 ${name}`);
    expect(title.className).toContain('sr-only');
    const shown = title.nextElementSibling;
    expect(shown?.getAttribute('aria-hidden')).toBe('true');
    expect(shown?.getAttribute('title')).toBe(`02 ${name}`);
    expect(
      [...(shown?.children ?? [])].map((part) => part.textContent),
    ).toEqual([`02 ${name}`.slice(0, -10), '_final.obj']);
  });

  it('풀어쓴(NFD) 한글 이름도 글자가 깨지지 않게 자른다', () => {
    const name = '브라켓_최종본_왼쪽_오른쪽_확인용.stl'.normalize('NFD');
    const long = { ...sheetItem(1), file: { fileId: 'fil_1', name } };
    render(
      <QuoteReview
        quote={quoteSheetFixture({
          status: 'REJECTED',
          expiresAt: null,
          items: [long],
        })}
        names={null}
      />,
    );

    const full = `01 ${name}`.normalize('NFC');
    const shown = within(rows()[0]).getByText(full).nextElementSibling;
    expect(
      [...(shown?.children ?? [])].map((part) => part.textContent),
    ).toEqual([[...full].slice(0, -10).join(''), '른쪽_확인용.stl']);
  });

  it('품목에 재질 · 수량 조건을 함께 보인다', () => {
    render(<QuoteReview quote={inReview([])} names={null} />);

    expect(within(rows()[0]).getByText('01 part-1.stl')).toBeTruthy();
    expect(within(rows()[0]).getByText('선택한 재질 · 10개')).toBeTruthy();
  });
});

describe('QuoteReview 검토 이유 (DFM, docs/ui-rules.md 5.12)', () => {
  const WALL = dfmCheck({
    ruleCode: 'MIN_WALL',
    verdict: 'FAIL',
    measured: 0.35,
    threshold: 0.4,
    explanation:
      '벽이 너무 얇아 제작 중 깨질 수 있어요. 벽을 보강한 뒤 운영자에게 확인해 주세요.',
  });
  const OVERHANG = dfmCheck({
    ruleCode: 'OVERHANG',
    verdict: 'WARN',
    ackRequired: true,
    measured: 0.41,
    threshold: 0.3,
    explanation:
      '아래로 기울어진 면이 많아 서포트 자국과 후처리 비용이 늘 수 있어요.',
  });
  const CAVITY_PASS = dfmCheck({
    ruleCode: 'ENCLOSED_CAVITY',
    verdict: 'PASS',
    measured: 0,
    threshold: 0,
    explanation: '배출구 없는 내부 공간이 검출되지 않았어요.',
  });
  /** 판정까지 정한 품목 (sheetItem은 FAIL · 판정 없음을 만들지 않는다) */
  const judged = (
    itemNo: number,
    verdict: QuoteSheetItem['dfm']['verdict'],
    checks: DfmCheck[],
  ): QuoteSheetItem => ({ ...sheetItem(itemNo), dfm: { verdict, checks } });
  /** 2번이 벽 두께(제작 어려움) · 서포트(경고)로 검토 대상, 3번은 경고만 있어 대상이 아니다 */
  const dfmReview = (
    items = [
      sheetItem(1),
      judged(2, 'FAIL', [CAVITY_PASS, OVERHANG, WALL]),
      judged(3, 'WARN', [OVERHANG]),
    ],
    reviewItemNos = [2],
  ) => ({ ...inReview(reviewItemNos), items });
  /** 품목 줄만 (펼친 규칙 목록의 줄은 빼고) */
  const itemRows = () => [...itemList().children] as HTMLElement[];

  it('검토 대상 품목이 규칙에 걸렸으면 검토 대상 자리에 검토 이유 보기를 두고, 누르면 제작 어려움부터 펼친다', () => {
    render(<QuoteReview quote={dfmReview()} names={null} />);
    const row = itemRows()[1];
    const button = within(row).getByRole('button', { name: '검토 이유 보기' });

    expect(button.getAttribute('aria-expanded')).toBe('false');
    // 품목마다 같은 이름이라 어느 품목의 버튼인지 이어 읽는다
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toContain('02 part-2.stl');
    expect(within(row).queryByText('검토 대상')).toBeNull();
    expect(within(row).queryByRole('list', { name: '검토 이유' })).toBeNull();
    // 경고만 있는 3번은 검토 대상이 아니라 버튼이 없다
    expect(within(itemRows()[2]).queryByRole('button')).toBeNull();

    fireEvent.click(button);

    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toBe('검토 이유 접기');
    const list = within(row).getByRole('list', { name: '검토 이유' });
    expect(button.getAttribute('aria-controls')).toBe(list.id);
    const issues = within(list).getAllByRole('listitem');
    // 통과한 규칙(막힌 내부 공간)은 빼고 제작 어려움 → 경고. 판정은 배지 바탕 없이 이름 옆 글자
    expect(issues.map((issue) => issue.firstElementChild?.textContent)).toEqual(
      ['최소 벽 두께제작 어려움', '아래로 기울어진 면경고'],
    );
    expect(list.querySelector('[data-slot="badge"]')).toBeNull();
    expect(
      within(issues[0]).getByText('측정 0.35 mm · 기준 0.4 mm'),
    ).toBeTruthy();
    expect(issues[0].textContent).toContain(
      '벽이 너무 얇아 제작 중 깨질 수 있어요.',
    );
    expect(within(issues[1]).getByText('측정 41% · 기준 30%')).toBeTruthy();

    fireEvent.click(button);

    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(within(row).queryByRole('list', { name: '검토 이유' })).toBeNull();
  });

  it('동의가 필요 없는 경고(ackRequired=false)는 노란 경고 대신 흐린 안내 (S15P31D110-368)', () => {
    const FEATURE = dfmCheck({ ruleCode: 'MIN_FEATURE', verdict: 'WARN' });
    render(
      <QuoteReview
        quote={dfmReview([sheetItem(1), judged(2, 'FAIL', [WALL, FEATURE])])}
        names={null}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '검토 이유 보기' }));

    const issues = within(
      screen.getByRole('list', { name: '검토 이유' }),
    ).getAllByRole('listitem');
    expect(issues.map((issue) => issue.firstElementChild?.textContent)).toEqual(
      ['최소 벽 두께제작 어려움', '가는 돌출부안내'],
    );
    const label = within(issues[1]).getByText('안내');
    expect(label.className).toContain('text-muted-foreground');
    expect(label.className).not.toContain('text-warning');
  });

  it('펼칠 규칙 없이 판정만 있으면 검토 대상 아래 한 줄로 바로 알린다', () => {
    render(
      <QuoteReview
        quote={dfmReview(
          [
            judged(1, null, []),
            judged(2, 'FAIL', []),
            judged(3, 'PASS', [CAVITY_PASS]),
          ],
          [1, 2, 3],
        )}
        names={null}
      />,
    );
    const [unchecked, unlisted, passed] = itemRows();

    expect(screen.queryByRole('button', { name: /검토 이유/ })).toBeNull();
    expect(within(unchecked).getByText('검토 대상')).toBeTruthy();
    expect(
      within(unchecked).getByText('자동으로 검사하지 못했어요.'),
    ).toBeTruthy();
    // 문제 없음처럼 보이지 않게 제작이 어렵다고 알린다
    expect(
      within(unlisted).getByText('제작이 어려운 부분이 있어요.'),
    ).toBeTruthy();
    // 다른 사유(금액 · 재질 등)로 검토 대상이면 검토 대상만
    expect(within(passed).getByText('검토 대상')).toBeTruthy();
    expect(
      within(passed).queryByText(/검사하지 못했어요|제작이 어려운/),
    ).toBeNull();
  });

  it('막힌 내부 공간처럼 있다 · 없다로 재는 규칙은 측정 줄 없이 판정 · 설명만 펼치고, 빈 설명은 줄을 뺀다', () => {
    const cavity = dfmCheck({
      ruleCode: 'ENCLOSED_CAVITY',
      verdict: 'WARN',
      ackRequired: true,
      measured: 1,
      threshold: 0,
      explanation: '',
    });
    render(
      <QuoteReview
        quote={dfmReview([judged(1, 'WARN', [cavity])], [1])}
        names={null}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '검토 이유 보기' }));

    const issue = within(
      screen.getByRole('list', { name: '검토 이유' }),
    ).getByRole('listitem');
    expect(issue.textContent).toBe('막힌 내부 공간경고');
    expect(issue.children).toHaveLength(1);
  });

  it('반려된 견적은 어느 품목 때문인지 응답에 없어 검사 결과를 보이지 않는다', () => {
    render(
      <QuoteReview
        quote={{ ...rejectedQuote(), items: [judged(1, 'FAIL', [WALL])] }}
        names={null}
      />,
    );

    expect(screen.queryByRole('button', { name: /검토 이유/ })).toBeNull();
    expect(screen.queryByText('최소 벽 두께')).toBeNull();
    expect(screen.queryByText('제작이 어려운 부분이 있어요.')).toBeNull();
  });
});

describe('QuoteSheet (05 · 06 단계 표시 · 헤더 메뉴)', () => {
  /** 이 견적서 주소에서 헤더가 강조하는 메뉴 */
  const headerSection = () =>
    renderHook(() => useCurrentNavSection('/quotes/Q-1')).result.current;

  it('IN_REVIEW 견적은 견적 흐름 밖이라 단계 표시 없이 검토 중 안내를 보여 주고, 헤더는 내 주문 · 견적', async () => {
    setAccessToken('token');
    fakeBackend({ 'GET /api/v1/quotes/Q-1': () => json(200, inReview([2])) });
    render(<QuoteSheet />);

    expect(
      await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: '견적 단계' })).toBeNull();
    expect(headerSection()).toBe('history');
  });

  it('QUOTED 견적(05)은 단계 표시(03 견적 확인)를 두고 헤더는 견적 받기', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, quoteSheetFixture()),
    });
    render(<QuoteSheet />);

    const steps = await screen.findByRole('list', { name: '견적 단계' });
    expect(
      within(steps)
        .getAllByRole('listitem')
        .find((step) => step.getAttribute('aria-current') === 'step')
        ?.textContent,
    ).toContain('견적 확인');
    expect(headerSection()).toBe('quote');
  });

  it('05 검사 칸은 판정이 제작 어려움인데 규칙이 비면 문제 없음 대신 06과 같은 한 줄을, 막힌 내부 공간은 측정 줄 없이 보인다 (docs/ui-rules.md 5.12)', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(
          200,
          quoteSheetFixture({
            items: [
              {
                ...sheetItem(1),
                dfm: {
                  verdict: 'FAIL',
                  checks: [],
                },
              },
            ],
          }),
        ),
    });
    render(<QuoteSheet />);

    const dfm = await screen.findByRole('region', {
      name: '제작 가능 여부 검사',
    });
    expect(dfm.textContent).toContain('제작이 어려운 부분이 있어요.');
    expect(dfm.textContent).not.toContain('확인할 문제가 없어요.');
    cleanup();

    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(
          200,
          quoteSheetFixture({
            items: [
              sheetItem(1, [
                dfmCheck({
                  ruleCode: 'ENCLOSED_CAVITY',
                  verdict: 'PASS',
                  measured: 0,
                  threshold: 0,
                  explanation: '배출구 없는 내부 공간이 검출되지 않았어요.',
                }),
              ]),
            ],
          }),
        ),
    });
    render(<QuoteSheet />);

    const cavity = await screen.findByRole('region', {
      name: '제작 가능 여부 검사',
    });
    expect(cavity.textContent).toContain('막힌 내부 공간');
    expect(cavity.textContent).not.toContain('측정');
    cleanup();

    // 경고 규칙만 왔는데 판정이 제작 어려움이면 목록 위에 같은 한 줄, 빈 설명 줄은 그리지 않는다
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(
          200,
          quoteSheetFixture({
            items: [
              {
                ...sheetItem(1),
                dfm: {
                  verdict: 'FAIL',
                  checks: [
                    dfmCheck({
                      ruleCode: 'OVERHANG',
                      verdict: 'WARN',
                      explanation: '',
                    }),
                  ],
                },
              },
            ],
          }),
        ),
    });
    render(<QuoteSheet />);

    const warnOnly = await screen.findByRole('region', {
      name: '제작 가능 여부 검사',
    });
    expect(warnOnly.textContent).toContain('제작이 어려운 부분이 있어요.');
    expect(warnOnly.textContent).toContain('아래로 기울어진 면');
    expect(warnOnly.querySelectorAll('li p:empty')).toHaveLength(0);
  });

  it('05 단가 내역 · 납기는 오른쪽 견적 금액처럼 왼쪽 이름 · 오른쪽 값 한 줄씩 쌓는다', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, quoteSheetFixture()),
    });
    render(<QuoteSheet />);

    const rowsOf = (role: 'region' | 'complementary', name: string) =>
      within(screen.getByRole(role, { name }))
        .getAllByRole('term')
        .map((term) => [
          term.textContent,
          term.nextElementSibling?.textContent,
        ]);
    await screen.findByRole('region', { name: '단가 내역' });
    expect(rowsOf('region', '단가 내역')).toEqual([
      ['단가', '1,115원'],
      ['수량', '×10개'],
      ['수량 할인5% 할인', '−557원'],
      ['후처리품목마다 한 번', '+2,000원'],
      ['품목 금액부가세 전', '12,593원'],
    ]);
    expect(rowsOf('complementary', '견적 금액').slice(-2)).toEqual([
      ['예상 납기', '11월 6일 (금) · 6영업일'],
      ['희망 납기', '11월 20일 (금)'],
    ]);
  });

  it('05 단가 내역: 수량 할인이 없으면 "할인 없음" 줄을 두지 않는다 (QA)', async () => {
    setAccessToken('token');
    const sheet = quoteSheetFixture();
    const [first] = sheet.items;
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(200, {
          ...sheet,
          items: [
            {
              ...first!,
              price: {
                ...first!.price!,
                quantityDiscountRate: 1,
                lineTotal: first!.price!.lineTotal + 557,
              },
            },
          ],
        }),
    });
    render(<QuoteSheet />);

    const breakdown = await screen.findByRole('region', { name: '단가 내역' });
    expect(breakdown.textContent).not.toContain('수량 할인');
    expect(breakdown.textContent).not.toContain('할인 없음');
  });

  it('05 경고 개수는 견적 금액 상자에만: 검사 제목 옆 판정 배지는 없고, 견적서 PDF 받기는 견적 금액 카드 아래 (docs/screens.md 5장 4 · 78번)', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(
          200,
          quoteSheetFixture({
            items: [
              sheetItem(1, [
                dfmCheck({ ruleCode: 'OVERHANG', ackRequired: true }),
              ]),
            ],
          }),
        ),
    });
    render(<QuoteSheet />);

    const checks = await screen.findByRole('region', {
      name: '제작 가능 여부 검사',
    });
    // 규칙 줄의 경고 하나만 있고, 제목 옆에 판정 배지를 되풀이하지 않는다
    expect(checks.querySelectorAll('[data-slot=badge]')).toHaveLength(1);
    const summary = screen.getByRole('complementary', { name: '견적 금액' });
    // 경고가 주문을 막지 않는다는 결과부터 말하고, 품목 번호를 누르면 그 품목의 검사 결과로 간다
    expect(
      within(summary).getByText('경고 1개, 주문은 할 수 있어요'),
    ).toBeTruthy();
    within(summary).getByRole('button', { name: '품목 01 경고 보기' }).click();
    expect(document.activeElement?.id).toBe('quote-item-title');
    // 주 버튼(주문하기)과 다투지 않게 아래 바가 아닌 금액 카드에 테두리 버튼으로 둔다
    const pdf = within(summary).getByRole('button', {
      name: '견적서 PDF 받기',
    });
    expect(pdf.dataset.variant).toBe('secondary');
    expect(pdf.closest('footer')).toBeNull();
    expect(screen.getByRole('button', { name: '조건 바꾸기' })).toBeTruthy();
  });

  it.each(['ACCEPTED', 'EXPIRED'] as const)(
    '%s 견적도 가격이 확정돼 견적서 PDF를 받을 수 있다',
    async (status) => {
      setAccessToken('token');
      fakeBackend({
        'GET /api/v1/quotes/Q-1': () =>
          json(200, quoteSheetFixture({ status })),
      });
      render(<QuoteSheet />);

      const summary = await screen.findByRole('complementary', {
        name: '견적 금액',
      });
      expect(
        within(summary).getByRole('button', { name: '견적서 PDF 받기' }),
      ).toBeTruthy();
    },
  );

  it('05 아래 바는 주문하기 옆에 합계(부가세 포함) · 예상 납기를 두고, 첫 견적엔 1차 견적을 쓰지 않는다', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(200, quoteSheetFixture({ revisionNo: 1 })),
    });
    render(<QuoteSheet />);

    const order = await screen.findByRole('link', { name: '주문하기' });
    const footer = order.closest('footer');
    expect(footer?.textContent).toContain('합계27,720원');
    expect(footer?.textContent).toContain(
      '부가세 포함 · 예상 납기 11월 6일 (금)',
    );
    // 경고 확인 · 로그인은 주문 확정에서 이어지니 미리 말하지 않는다
    expect(footer?.textContent).not.toContain('주문하기를 누르면');
    expect(screen.queryByText(/1차 견적/)).toBeNull();
    expect(
      screen.getByRole('heading', { level: 1 }).closest('header')?.textContent,
    ).toBe('견적서 Q-1주문 가능'); // 제목줄은 견적번호와 상태만 (차수 · 마감은 2026-11-13에 뺐다)
  });

  it('금액이 빠진 품목이 있으면 견적서 PDF 버튼을 두지 않는다(서버 409)', async () => {
    setAccessToken('token');
    const quote = quoteSheetFixture();
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(200, { ...quote, summary: { ...quote.summary, partial: true } }),
    });
    render(<QuoteSheet />);

    await screen.findByRole('complementary', { name: '견적 금액' });
    expect(screen.queryByRole('button', { name: /PDF/ })).toBeNull();
  });

  it('REJECTED 견적은 흐름이 끝나 단계 표시 없이 반려 안내를 보여 준다', async () => {
    setAccessToken('token');
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () =>
        json(200, quoteSheetFixture({ status: 'REJECTED', expiresAt: null })),
    });
    render(<QuoteSheet />);

    expect(
      await screen.findByRole('heading', { name: '견적을 드릴 수 없어요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: '견적 단계' })).toBeNull();
    // 견적 흐름 밖이라 헤더는 내 주문 · 견적
    expect(headerSection()).toBe('history');
  });

  it('불러오지 못해도 상태를 모르니 헤더는 직전 강조를 둔다', async () => {
    setAccessToken('token');
    // 내 견적(/quotes)에서 연다
    renderHook(() => useCurrentNavSection('/quotes'));
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => apiError(500, 'INTERNAL_ERROR'),
    });
    render(<QuoteSheet />);

    await screen.findByRole('button', { name: /다시 시도/ });
    expect(headerSection()).toBe('history');
  });

  it('불러오는 중에는 단계 표시를 빼고 헤더는 직전 강조를 둔다', async () => {
    setAccessToken('token');
    // 내 견적(/quotes)에서 연다
    renderHook(() => useCurrentNavSection('/quotes'));
    fakeBackend({ 'GET /api/v1/quotes/Q-1': () => new Promise(() => {}) });
    render(<QuoteSheet />);

    expect(await screen.findByText('견적서를 불러오는 중이에요')).toBeTruthy();
    expect(screen.queryByRole('list', { name: '견적 단계' })).toBeNull();
    expect(headerSection()).toBe('history');
  });
});
