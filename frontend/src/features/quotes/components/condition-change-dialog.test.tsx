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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { QuoteEstimate } from '../api/quotes-api';
import type { QuoteSheet as Quote } from '../api/quote-sheet-api';
import { catalog } from '../utils/test-interpret';
import { quoteSheetFixture, sheetItem } from '../utils/test-quote-sheet';
import { QuoteSheet } from './quote-sheet';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1',
}));

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
const REVISE = 'POST /api/v1/quotes/Q-1/revisions';
// 미리보기는 0.5초 모아 부른다
const AFTER_ESTIMATE = { timeout: 2000 };

/** 품목 1은 스탠다드 그레이 10개, 품목 2는 고강도 3개. 합계 27,720원 */
function twoItems(overrides: Partial<Quote> = {}): Quote {
  const second = sheetItem(2);
  return quoteSheetFixture({
    items: [
      sheetItem(1),
      {
        ...second,
        options: { ...second.options, materialCode: 'TOUGH', quantity: 3 },
      },
    ],
    ...overrides,
  });
}

function estimate(
  totalWithVat: number,
  review: Partial<QuoteEstimate> = {},
): QuoteEstimate {
  const quote = twoItems();
  return {
    currency: 'KRW',
    items: quote.items.map((item) => ({ ...item, itemTotalWithVat: null })),
    summary: { ...quote.summary, totalWithVat },
    reviewRequired: false,
    reviewItemNos: [],
    reviewNotice: null,
    reviewReasons: [],
    ...review,
  };
}

function backend(
  quote: Quote,
  onEstimate: (call: BackendCall) => Response = () =>
    json(200, estimate(30000)),
  onRevise: (call: BackendCall) => Response | Promise<Response> = () =>
    json(201, revised()),
) {
  setAccessToken('token');
  return fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'GET /api/v1/materials': () => json(200, { items: catalog.materials }),
    'GET /api/v1/finishes': () => json(200, { items: catalog.finishes }),
    [ESTIMATE]: onEstimate,
    [REVISE]: onRevise,
  });
}

/** 받은 3차 견적. 두 품목 모두 스탠다드 그레이 10개. 검토로 넘어갔으면 유효기간이 없다 */
function revised(status: 'QUOTED' | 'IN_REVIEW' = 'QUOTED'): Quote {
  return twoItems({
    revisionNo: 3,
    status,
    items: [sheetItem(1), sheetItem(2)],
    ...(status === 'IN_REVIEW' && {
      expiresAt: null,
      review: {
        message: '운영자가 확인 중입니다.',
        expectedReplyAt: null,
        reviewItemNos: [2],
      },
    }),
  });
}

/** details가 있는 실패 응답 */
function failure(
  status: number,
  code: string,
  details: Record<string, unknown> = {},
) {
  return json(status, { error: { code, message: code, details } });
}

const reviseCalls = (calls: BackendCall[]) =>
  calls.filter((c) => `${c.method} ${c.path}` === REVISE);

async function openDialog() {
  render(<QuoteSheet />);
  fireEvent.click(await screen.findByRole('button', { name: '조건 바꾸기' }));
  return screen.findByRole('dialog', { name: '조건 바꾸기' });
}

/** 받아 둔 응답(재질 · 후처리 목록 등)을 화면에 반영할 때까지 기다린다 */
const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** 품목 탭. 이름 바로 뒤에 배지(바뀜 · 검토 대상)를 읽는다 */
const tab = (dialog: HTMLElement, name: string, badge = '') =>
  within(within(dialog).getByRole('list', { name: '품목' })).getByRole(
    'button',
    { name: `${name}${badge}` },
  );

/**
 * 품목 2 탭에서 품목 1과 같은 조건(스탠다드 그레이 10개)을 고르고 품목 1 탭으로 돌아온다.
 * 바뀐 품목은 품목 2 하나다. 미리보기는 기다리지 않는다(받기 전에 누르는 시험이 있다)
 */
async function changeSecondItem(dialog: HTMLElement) {
  fireEvent.click(tab(dialog, '02 part-2.stl'));
  fireEvent.click(
    await within(dialog).findByRole('radio', { name: '스탠다드 그레이' }),
  );
  // 수량 칸은 품목마다 새로 그리므로 탭을 옮긴 뒤 다시 찾는다
  const quantity = within(dialog).getByRole('spinbutton');
  fireEvent.change(quantity, { target: { value: '10' } });
  fireEvent.blur(quantity);
  fireEvent.click(tab(dialog, '01 part-1.stl'));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
  push.mockClear();
});

describe('조건 바꾸기 대화상자 (05-2)', () => {
  it('05에서 고른 품목 탭으로 열고, 바꾸기 전에는 견적서 금액과 지금 합계를 보인다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();

    expect(tab(dialog, '01 part-1.stl').getAttribute('aria-current')).toBe(
      'true',
    );
    expect(
      tab(dialog, '02 part-2.stl').getAttribute('aria-current'),
    ).toBeNull();
    expect(
      within(dialog).getByRole('heading', { name: '01 part-1.stl' }),
    ).toBeTruthy();
    // 02와 같은 재질 카드 · 수량 칸에 견적서 조건이 골라져 있다
    const grey = await within(dialog).findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect((grey as HTMLInputElement).checked).toBe(true);
    expect(
      (within(dialog).getByRole('spinbutton') as HTMLInputElement).value,
    ).toBe('10');
    // 품목 금액(부가세 전)은 본문에 두지 않는다 (S15P31D110-330)
    expect(within(dialog).queryByText('이 품목 금액')).toBeNull();
    expect(within(dialog).queryByText('12,593원')).toBeNull();
    expect(within(dialog).getByText('지금 견적 합계')).toBeTruthy();
    expect(within(dialog).getByText('27,720원')).toBeTruthy();
    expect(countCalls(calls, ESTIMATE)).toBe(0);
  });

  it('재질 목록을 불러 둔 뒤 열면 고른 재질로 포커스가 가고, 다시 열어도 목록을 또 부르지 않는다', async () => {
    const calls = backend(twoItems());
    render(<QuoteSheet />);
    const trigger = await screen.findByRole('button', { name: '조건 바꾸기' });
    await settle();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '조건 바꾸기' });

    expect(document.activeElement).toBe(
      within(dialog).getByRole('radio', { name: '스탠다드 그레이' }),
    );
    const fetched = countCalls(calls, 'GET /api/v1/materials');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByRole('button', { name: '조건 바꾸기' }));
    await screen.findByRole('dialog', { name: '조건 바꾸기' });
    expect(countCalls(calls, 'GET /api/v1/materials')).toBe(fetched);
  });

  it('아래 줄에는 합계와 바뀐 금액만 두고, 금액 자세히 버튼과 금액 자세히 영역이 없다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    const noDetail = () => {
      expect(
        within(dialog).queryByRole('button', { name: '금액 자세히' }),
      ).toBeNull();
      expect(
        within(dialog).queryByRole('button', { name: '금액 접기' }),
      ).toBeNull();
      expect(
        within(dialog).queryByRole('region', { name: '금액 자세히' }),
      ).toBeNull();
    };
    noDetail();

    // 조건을 바꿔 바뀐 금액이 나와도 그대로 없다
    fireEvent.click(
      await within(dialog).findByRole('button', { name: '수량 늘리기' }),
    );
    await within(dialog).findByText(
      '기존 견적보다 2,280원 비싸져요',
      {},
      AFTER_ESTIMATE,
    );
    noDetail();
  });

  it('재질을 바꾸면 그 재질에서 못 쓰는 후처리 · 고정밀은 고를 수 없고, 바꾼 조건으로 다시 계산한다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();
    fireEvent.click(
      await within(dialog).findByRole('checkbox', { name: '도색 +2일' }),
    );
    expect(
      within(dialog).getByRole('checkbox', {
        name: /고정밀 출력/,
      }),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('radio', { name: '고강도' }));

    // 고강도는 연마만 되고 고정밀(0.05mm)이 없다 (test-interpret.ts 재질 목록)
    // 못 쓰는 후처리는 칩을 빼고 따로 알리지 않는다 (5차 QA 12번)
    expect(within(dialog).queryByRole('checkbox', { name: /도색/ })).toBeNull();
    expect(
      within(dialog).queryByText(/다른 재질에서 고를 수 있어요/),
    ).toBeNull();
    expect(
      within(dialog).queryByRole('checkbox', { name: /고정밀/ }),
    ).toBeNull();
    expect(tab(dialog, '01 part-1.stl', '바뀜')).toBeTruthy();
    expect(
      await within(dialog).findByText('바꾼 견적 합계', {}, AFTER_ESTIMATE),
    ).toBeTruthy();
    await within(dialog).findByText('30,000원', {}, AFTER_ESTIMATE);
    expect(
      calls.filter((c) => `${c.method} ${c.path}` === ESTIMATE).at(-1)?.body,
    ).toEqual({
      items: [
        {
          itemNo: 1,
          materialCode: 'TOUGH',
          quantity: 10,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
      ],
    });
  });

  it('수량을 바꾸면 그 수량으로 다시 계산하고, 다른 품목 탭으로 옮기면 그 품목 조건을 보인다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();

    fireEvent.click(
      await within(dialog).findByRole('button', { name: '수량 늘리기' }),
    );
    await within(dialog).findByText('30,000원', {}, AFTER_ESTIMATE);
    expect(
      calls.find((c) => `${c.method} ${c.path}` === ESTIMATE)?.body,
    ).toMatchObject({ items: [{ itemNo: 1, quantity: 11 }] });

    fireEvent.click(tab(dialog, '02 part-2.stl'));

    expect(
      within(dialog).getByRole('heading', { name: '02 part-2.stl' }),
    ).toBeTruthy();
    expect(
      (
        within(dialog).getByRole('radio', {
          name: '고강도',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (within(dialog).getByRole('spinbutton') as HTMLInputElement).value,
    ).toBe('3');
  });

  it('재질 · 후처리 목록을 불러오지 못하면 다시 불러오기를 보인다', async () => {
    setAccessToken('token');
    let fail = true;
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, twoItems()),
      'GET /api/v1/materials': () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, { items: catalog.materials }),
      'GET /api/v1/finishes': () => json(200, { items: catalog.finishes }),
    });
    const dialog = await openDialog();
    const retry = await within(dialog).findByRole('button', {
      name: '다시 불러오기',
    });
    // 다시 할 수 있는 오류: 빨간 상자 없이 문구 옆 옅은 파랑 작은 버튼 (docs/ui-rules.md 2.3)
    expect(retry.dataset.variant).toBe('soft');

    fail = false;
    const before = countCalls(calls, 'GET /api/v1/materials');
    fireEvent.click(retry);

    expect(
      await within(dialog).findByRole('radio', { name: '스탠다드 그레이' }),
    ).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/materials')).toBe(before + 1);
  });

  it('바꾸기 전에는 다음 차수 견적 받기를 누를 수 없고 까닭을 읽어 준다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    const save = within(dialog).getByRole('button', {
      name: '새 견적 받기',
    });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(
      document.getElementById(save.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe('조건을 바꾸면 받을 수 있어요');

    fireEvent.click(
      await within(dialog).findByRole('button', { name: '수량 늘리기' }),
    );
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(save.getAttribute('aria-describedby')).toBeNull();
  });

  it('다른 품목 탭에서 조건을 바꾸면 그 품목을 바뀜으로 표시하고, 바꾼 품목만 보내 합계와 차이를 다시 보인다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();

    await changeSecondItem(dialog);

    expect(tab(dialog, '02 part-2.stl', '바뀜')).toBeTruthy();
    expect(tab(dialog, '01 part-1.stl')).toBeTruthy();
    // 오르면 경고색. 좁은 화면에서도 접지 않는 줄이다
    expect(
      (
        await within(dialog).findByText(
          '기존 견적보다 2,280원 비싸져요',
          {},
          AFTER_ESTIMATE,
        )
      ).className,
    ).toContain('text-warning');
    expect(within(dialog).getByText('바꾼 견적 합계')).toBeTruthy();
    expect(within(dialog).getByText('30,000원')).toBeTruthy();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect(
      calls.find((c) => `${c.method} ${c.path}` === ESTIMATE)?.body,
    ).toEqual({
      items: [
        {
          itemNo: 2,
          materialCode: 'STD_GREY',
          quantity: 10,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
      ],
    });
  });

  it('검토가 필요한 변경이면 서버 안내와 검토 대상 품목을 보인다', async () => {
    const notice =
      '이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.';
    backend(twoItems(), () =>
      json(
        200,
        estimate(30000, {
          reviewRequired: true,
          reviewItemNos: [2],
          reviewNotice: notice,
        }),
      ),
    );
    const dialog = await openDialog();

    await changeSecondItem(dialog);

    const review = await within(dialog).findByRole(
      'region',
      { name: '이대로 바꾸면 운영자 확인이 필요해요' },
      AFTER_ESTIMATE,
    );
    expect(review.textContent).toContain('운영자 확인으로 넘어가며');
    expect(tab(dialog, '02 part-2.stl', '검토 대상')).toBeTruthy();
  });

  it('계산하지 못하면 다시 계산하기로 같은 조건을 다시 부른다', async () => {
    let fail = true;
    const calls = backend(twoItems(), () =>
      fail ? apiError(500, 'INTERNAL_ERROR') : json(200, estimate(30000)),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    const retry = await within(dialog).findByRole(
      'button',
      { name: '다시 계산하기' },
      AFTER_ESTIMATE,
    );
    expect(within(dialog).getByText('계산하지 못했어요')).toBeTruthy();

    fail = false;
    fireEvent.click(retry);

    expect(
      await within(dialog).findByText('30,000원', {}, AFTER_ESTIMATE),
    ).toBeTruthy();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
  });

  it('유효기간이 지났으면(410) 칸을 거두고 작은 창으로 새 견적 받기를 둔다. 닫으면 05도 만료로 바꾼다', async () => {
    backend(twoItems(), () => apiError(410, 'QUOTE_EXPIRED'));
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    const locked = await screen.findByRole(
      'alertdialog',
      { name: '주문 기한이 지났어요' },
      AFTER_ESTIMATE,
    );
    expect(locked.textContent).toContain('바꾼 조건은 저장되지 않았어요.');
    expect(
      within(locked)
        .getByRole('link', { name: '새 견적 받기' })
        .getAttribute('href'),
    ).toBe('/quote/new');
    // 바꿀 수 없으니 탭 · 재질 칸 · 합계를 두지 않고, 닫기 버튼과 같은 X도 두지 않는다
    expect(within(locked).queryByRole('radio')).toBeNull();
    expect(within(locked).queryByText('바꾼 견적 합계')).toBeNull();
    expect(within(locked).getAllByRole('button')).toHaveLength(1);

    fireEvent.click(within(locked).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // 주문할 수 있는 견적처럼 남지 않는다
    expect(screen.queryByRole('button', { name: '조건 바꾸기' })).toBeNull();
    expect(screen.queryByRole('link', { name: '주문하기' })).toBeNull();
    expect(
      screen.getAllByRole('link', { name: '새 견적 받기' }).length,
    ).toBeGreaterThan(0);
  });

  it('그사이 견적 상태가 바뀌었으면(409) 견적서를 다시 불러오게 하고, 닫아도 다시 불러온다', async () => {
    const calls = backend(twoItems(), () =>
      apiError(409, 'QUOTE_NOT_EDITABLE'),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    const locked = await screen.findByRole(
      'alertdialog',
      { name: '견적 상태가 바뀌었어요' },
      AFTER_ESTIMATE,
    );
    const reload = within(locked).getByRole('button', {
      name: '견적서 다시 불러오기',
    });
    // 확인 창의 할 일은 파란 글자 버튼 (docs/ui-rules.md 2.11, S15P31D110-380)
    expect(reload.dataset.variant).toBe('quiet-primary');
    fireEvent.click(within(locked).getByRole('button', { name: '닫기' }));

    expect(
      await screen.findByRole('button', { name: '조건 바꾸기' }),
    ).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2);
  });

  it('바꾼 게 있으면 닫기 전에 한 번 묻고, 계속 바꾸기를 누르면 바꾼 조건이 남는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    const confirm = await screen.findByRole('dialog', {
      name: '닫으면 바꾼 조건이 사라져요',
    });
    expect(confirm.textContent).toContain('품목 1개를 바꿨어요.');
    // 실수로 Enter를 눌러도 바꾼 조건이 남게 첫 버튼(계속 바꾸기)에 포커스가 간다
    expect(document.activeElement?.textContent).toBe('계속 바꾸기');

    fireEvent.click(
      within(confirm).getByRole('button', { name: '계속 바꾸기' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: '닫으면 바꾼 조건이 사라져요' }),
      ).toBeNull(),
    );
    expect(tab(dialog, '02 part-2.stl', '바뀜')).toBeTruthy();
  });

  it('닫기로 닫았다 다시 열면 견적서 조건에서 다시 시작한다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    const confirm = await screen.findByRole('dialog', {
      name: '닫으면 바꾼 조건이 사라져요',
    });

    fireEvent.click(within(confirm).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '조건 바꾸기' }));
    const reopened = await screen.findByRole('dialog', { name: '조건 바꾸기' });
    expect(tab(reopened, '02 part-2.stl')).toBeTruthy();
  });

  it('희망 수령일만 바꿔도 금액을 다시 계산하고, 새 견적 받기에 함께 보낸다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();

    // 견적서의 희망 수령일(2026-11-20)을 비운다
    fireEvent.click(
      within(dialog).getByRole('button', { name: /희망 수령일/ }),
    );
    fireEvent.click(await screen.findByRole('button', { name: '비우기' }));

    await waitFor(
      () => expect(countCalls(calls, ESTIMATE)).toBe(1),
      AFTER_ESTIMATE,
    );
    // 품목은 그대로라 품목 없이 희망 수령일만 보낸다(null은 희망 수령일 없이 계산)
    expect(
      calls.find((c) => `${c.method} ${c.path}` === ESTIMATE)?.body,
    ).toEqual({ requestedDueDate: null, items: [] });

    fireEvent.click(
      within(dialog).getByRole('button', { name: '새 견적 받기' }),
    );
    await waitFor(() => expect(reviseCalls(calls)).toHaveLength(1));
    expect(reviseCalls(calls)[0]?.body).toMatchObject({
      baseRevisionNo: 2,
      requestedDueDate: null,
    });
  });

  it('희망 수령일을 바꾸지 않으면 새 견적 받기에 싣지 않는다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    await waitFor(
      () => expect(countCalls(calls, ESTIMATE)).toBe(1),
      AFTER_ESTIMATE,
    );

    fireEvent.click(
      within(dialog).getByRole('button', { name: '새 견적 받기' }),
    );
    await waitFor(() => expect(reviseCalls(calls)).toHaveLength(1));
    expect(reviseCalls(calls)[0]?.body).not.toHaveProperty('requestedDueDate');
  });

  it('희망 수령일만 바꾸고 닫으면 그것을 알리고, 닫기는 빨간 글자 버튼이다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: /희망 수령일/ }),
    );
    fireEvent.click(await screen.findByRole('button', { name: '비우기' }));

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    const confirm = await screen.findByRole('dialog', {
      name: '닫으면 바꾼 조건이 사라져요',
    });
    expect(confirm.textContent).toContain('희망 수령일을 바꿨어요.');
    // 바꾼 조건을 되돌릴 수 없어 빨간 글자 (docs/ui-rules.md 2.11)
    const close = within(confirm).getByRole('button', { name: '닫기' });
    expect(close.className).toContain('text-danger');
    expect(close.className).not.toContain('border-danger');
  });

  it('오른쪽 위 X 없이 아래 취소 버튼으로 닫는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    expect(within(dialog).queryByRole('button', { name: '닫기' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '취소' })).toBeTruthy();
  });

  it('바꾼 게 없으면 묻지 않고 바로 닫는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('이 품목 되돌리기는 바꾼 품목에만 보이고, 누르면 그 품목만 견적서 조건으로 돌아가며 포커스는 품목 제목으로 간다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    expect(
      within(dialog).queryByRole('button', { name: '이 품목 되돌리기' }),
    ).toBeNull();
    await changeSecondItem(dialog);
    fireEvent.click(tab(dialog, '02 part-2.stl', '바뀜'));

    fireEvent.click(
      within(dialog).getByRole('button', { name: '이 품목 되돌리기' }),
    );

    expect(tab(dialog, '02 part-2.stl')).toBeTruthy();
    expect(
      (
        within(dialog).getByRole('radio', {
          name: '고강도',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (within(dialog).getByRole('spinbutton') as HTMLInputElement).value,
    ).toBe('3');
    expect(
      within(dialog).queryByRole('button', { name: '이 품목 되돌리기' }),
    ).toBeNull();
    // 누른 버튼이 사라지니 품목 제목으로 포커스를 옮긴다
    expect(document.activeElement).toBe(
      within(dialog).getByRole('heading', { name: '02 part-2.stl' }),
    );
    // 다 되돌렸으니 닫을 때 묻지 않는다
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('납기가 바뀌면 금액 차이 옆에 알린다', async () => {
    backend(twoItems(), () => {
      const result = estimate(30000);
      return json(200, {
        ...result,
        summary: { ...result.summary, expectedDueDate: '2026-11-08' },
      });
    });
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    // 견적서 예상 납기는 2026-11-06 (test-quote-sheet.ts)
    expect(
      (await within(dialog).findByText('납기 2일 늦어요', {}, AFTER_ESTIMATE))
        .className,
    ).toContain('text-warning');
  });

  it('품목이 하나면 품목 탭이 없다', async () => {
    backend(quoteSheetFixture());
    const dialog = await openDialog();

    expect(within(dialog).queryByRole('list', { name: '품목' })).toBeNull();
  });

  it('품목이 여럿이어도 모든 품목에 적용 버튼이 없다. 품목을 바꾼 뒤에도 그대로다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    expect(within(dialog).getByRole('list', { name: '품목' })).toBeTruthy();
    expect(
      within(dialog).queryByRole('button', { name: '모든 품목에 적용' }),
    ).toBeNull();

    fireEvent.click(
      await within(dialog).findByRole('button', { name: '수량 늘리기' }),
    );
    expect(tab(dialog, '01 part-1.stl', '바뀜')).toBeTruthy();
    expect(
      within(dialog).queryByRole('button', { name: '모든 품목에 적용' }),
    ).toBeNull();
  });

  it('주문할 수 없는 견적(만료 · 주문함)에는 조건 바꾸기가 없다', async () => {
    backend(quoteSheetFixture({ status: 'EXPIRED' }));
    render(<QuoteSheet />);

    expect(
      await screen.findByRole('link', { name: '새 견적 받기' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 바꾸기' })).toBeNull();
  });
});

describe('다음 차수 견적 받기 (POST /revisions)', () => {
  const save = (dialog: HTMLElement) =>
    within(dialog).getByRole('button', { name: '새 견적 받기' });
  const REVIEW_NOTICE =
    '이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.';
  const confirmReview = async () =>
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: '운영자 확인이 필요해요' }),
      ).getByRole('button', { name: '이대로 받기' }),
    );
  const sentAccept = (call: BackendCall) =>
    (call.body as { acceptReview?: boolean }).acceptReview === true;

  it('바꾼 조건을 품목 전체 목록과 보이던 차수로 보내고, 받으면 대화상자를 닫고 05를 새 차수로 다시 그린다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(save(dialog));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [call] = reviseCalls(calls);
    // 바꾸지 않은 품목 1도 넣는다. 빠진 품목은 견적서에서 빠진다
    expect(call?.body).toEqual({
      baseRevisionNo: 2,
      items: [1, 2].map((itemNo) => ({
        itemNo,
        materialCode: 'STD_GREY',
        quantity: 10,
        finishCodes: [],
        layerHeightMm: 0.1,
      })),
    });
    expect(call?.headers.get('Idempotency-Key')).toBeTruthy();
    // 받은 견적서로 바로 그린다. 다시 불러오지 않는다
    expect(
      screen.getByRole('heading', { level: 1 }).closest('header')?.textContent,
    ).toBe('견적서 Q-1주문 가능'); // 제목줄은 견적번호와 상태만 (차수 · 마감은 2026-11-13에 뺐다)
    // 화면에는 바뀐 차수 · 금액만 두고, 받았다는 말은 화면 읽기 프로그램에만 알린다
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('3번째 견적을 받았어요');
    expect(status.className).toContain('sr-only');
    expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(1);

    // 다시 열면 받은 차수의 조건에서 시작한다
    fireEvent.click(screen.getByRole('button', { name: '조건 바꾸기' }));
    const reopened = await screen.findByRole('dialog', { name: '조건 바꾸기' });
    expect(tab(reopened, '02 part-2.stl')).toBeTruthy();
    expect(
      within(reopened).getByRole('button', { name: '새 견적 받기' }),
    ).toBeTruthy();
  });

  it('두 번 눌러도 한 번만 보내고, 받는 동안에는 칸을 잠그고 닫지 않는다', async () => {
    let answer: (response: Response) => void = () => undefined;
    const calls = backend(
      twoItems(),
      undefined,
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    const button = save(dialog);
    fireEvent.click(button);
    fireEvent.click(button);

    const pending = await within(dialog).findByRole('button', {
      name: '받는 중',
    });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    expect(
      (
        within(dialog).getByRole('button', {
          name: '취소',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    // 칸은 감싼 fieldset으로 잠근다
    expect(within(dialog).getByRole('spinbutton').matches(':disabled')).toBe(
      true,
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: '조건 바꾸기' })).toBeTruthy();

    answer(json(201, revised()));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reviseCalls(calls)).toHaveLength(1);
  });

  it('미리보기가 운영자 확인 대상이라고 알렸으면 확인 창부터 띄우고, 이대로 받으면 acceptReview를 붙여 보내 06 검토 중으로 바뀐다', async () => {
    const calls = backend(
      twoItems(),
      () =>
        json(
          200,
          estimate(30000, {
            reviewRequired: true,
            reviewItemNos: [2],
            reviewNotice: REVIEW_NOTICE,
            reviewReasons: [
              {
                code: 'QUANTITY_LIMIT',
                itemNo: 2,
                ruleCode: null,
                threshold: null,
                limitKrw: null,
              },
            ],
          }),
        ),
      () => json(201, revised('IN_REVIEW')),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    const notice = await within(dialog).findByRole(
      'region',
      { name: '이대로 바꾸면 운영자 확인이 필요해요' },
      AFTER_ESTIMATE,
    );
    // 안내 상자에도 서버 사유의 태그를 보인다 (2026-11-19)
    expect(
      within(notice).getByText('한 번에 만들기엔 양이 많아요'),
    ).toBeTruthy();

    fireEvent.click(save(dialog));
    const confirm = await screen.findByRole('dialog', {
      name: '운영자 확인이 필요해요',
    });
    // 확인 창은 품목이 둘이라 그 품목 이름 아래 태그를 둔다
    expect(
      within(confirm).getByRole('list', {
        name: /운영자 확인 사유$/,
      }).textContent,
    ).toBe('한 번에 만들기엔 양이 많아요');
    expect(reviseCalls(calls)).toHaveLength(0);
    // 조건 고치기는 보내지 않고 대화상자로 돌아간다
    fireEvent.click(
      within(confirm).getByRole('button', { name: '조건 고치기' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: '운영자 확인이 필요해요' }),
      ).toBeNull(),
    );
    expect(reviseCalls(calls)).toHaveLength(0);

    fireEvent.click(save(dialog));
    await confirmReview();

    expect(
      await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(
      '운영자가 확인하고 있어요',
    );
    const sent = reviseCalls(calls);
    expect(sent).toHaveLength(1);
    expect(sent.every(sentAccept)).toBe(true);
  });

  it('미리보기로 몰랐어도 서버가 확인이 필요하다고 하면(409) 같은 확인 창으로 잇고 같은 키로 다시 보낸다', async () => {
    const calls = backend(twoItems(), undefined, (call) =>
      sentAccept(call)
        ? json(201, revised('IN_REVIEW'))
        : failure(409, 'REVIEW_CONFIRMATION_REQUIRED', {
            reviewNotice: REVIEW_NOTICE,
            reviewItemNos: [2],
            reviewReasons: [
              {
                code: 'HIGH_AMOUNT',
                itemNo: null,
                ruleCode: null,
                threshold: null,
                limitKrw: 3_000_000,
              },
            ],
          }),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    // 미리보기를 받기 전에 누른다
    fireEvent.click(save(dialog));

    // 409 details의 사유를 확인 창에 보인다 (2026-11-19)
    const shown = await screen.findByRole('dialog', {
      name: '운영자 확인이 필요해요',
    });
    expect(
      within(shown).getByText('부가세 전 300만 원 이상이라 검토가 필요해요'),
    ).toBeTruthy();
    await confirmReview();

    expect(
      await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
    const [first, second] = reviseCalls(calls);
    expect(first && sentAccept(first)).toBe(false);
    expect(second && sentAccept(second)).toBe(true);
    expect(second?.headers.get('Idempotency-Key')).toBe(
      first?.headers.get('Idempotency-Key'),
    );
  });

  it('수량 · 적층 두께가 맞지 않으면(400) 그 품목 탭을 열어 알리고, 조건을 고치면 문구를 지우고 새 키로 보낸다', async () => {
    let fail = true;
    const calls = backend(twoItems(), undefined, () =>
      fail
        ? failure(400, 'VALIDATION_FAILED', { itemNo: 2 })
        : json(201, revised()),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(save(dialog));

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'part-2.stl의 조건을 다시 골라주세요.',
    );
    expect(
      tab(dialog, '02 part-2.stl', '바뀜').getAttribute('aria-current'),
    ).toBe('true');
    const quantity = within(dialog).getByRole('spinbutton');
    fireEvent.change(quantity, { target: { value: '20' } });
    fireEvent.blur(quantity);
    expect(within(dialog).queryByRole('alert')).toBeNull();

    fail = false;
    fireEvent.click(save(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [first, second] = reviseCalls(calls);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(
      first?.headers.get('Idempotency-Key'),
    );
  });

  it('품목 파일을 읽을 수 없으면(410 FILE_DELETED) 알리고, 다시 보내도 같아 버튼을 잠근다', async () => {
    const calls = backend(twoItems(), undefined, () =>
      failure(410, 'FILE_DELETED', { itemNo: 1 }),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(save(dialog));

    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'part-1.stl을 읽을 수 없어요. 새 견적을 받아주세요.',
    );
    expect((save(dialog) as HTMLButtonElement).disabled).toBe(true);
    // 조건을 바꿔도 풀리지 않는다
    fireEvent.click(tab(dialog, '02 part-2.stl', '바뀜'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: '이 품목 되돌리기' }),
    );
    expect(within(dialog).getByRole('alert')).toBeTruthy();
    expect(reviseCalls(calls)).toHaveLength(1);
  });

  it('유효기간이 지났으면(410) 작은 창으로 새 견적 받기를 둔다', async () => {
    backend(twoItems(), undefined, () => apiError(410, 'QUOTE_EXPIRED'));
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(save(dialog));

    const locked = await screen.findByRole('alertdialog', {
      name: '주문 기한이 지났어요',
    });
    expect(
      within(locked).getByRole('link', { name: '새 견적 받기' }),
    ).toBeTruthy();
    expect(within(locked).queryByRole('radio')).toBeNull();
  });

  it.each(['QUOTE_NOT_EDITABLE', 'QUOTE_REVISION_CHANGED'])(
    '바꿀 수 없는 상태면(409 %s) 견적서를 다시 불러오게 한다',
    async (code) => {
      const calls = backend(twoItems(), undefined, () => apiError(409, code));
      const dialog = await openDialog();
      await changeSecondItem(dialog);

      fireEvent.click(save(dialog));

      const locked = await screen.findByRole('alertdialog', {
        name: '견적 상태가 바뀌었어요',
      });
      expect(locked.textContent).toContain('견적서를 다시 불러와주세요.');
      fireEvent.click(
        within(locked).getByRole('button', { name: '견적서 다시 불러오기' }),
      );
      await screen.findByRole('button', { name: '조건 바꾸기' });
      expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2);
    },
  );

  it('받는 동안 지난 차수의 유효기간이 지나도, 새 차수를 받으면 새 유효기간으로 주문 · 조건 바꾸기를 할 수 있다', async () => {
    let answer: (response: Response) => void = () => undefined;
    backend(
      twoItems({ expiresAt: new Date(Date.now() + 1500).toISOString() }),
      undefined,
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    fireEvent.click(save(dialog));
    // 받는 중에 지난 차수가 만료된다
    await screen.findByRole(
      'alertdialog',
      { name: '주문 기한이 지났어요' },
      { timeout: 3000 },
    );

    answer(json(201, revised()));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(
      screen.getByRole('heading', { level: 1 }).closest('header')?.textContent,
    ).toBe('견적서 Q-1주문 가능'); // 제목줄은 견적번호와 상태만 (차수 · 마감은 2026-11-13에 뺐다)
    expect(screen.queryByText('만료')).toBeNull();
    expect(screen.getByRole('button', { name: '조건 바꾸기' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /주문하기/ })).toBeTruthy();
  });

  it('운영자 확인에 동의한 요청의 응답을 못 받으면, 다시 누를 때 같은 키 · 같은 본문(acceptReview 포함)으로 보낸다', async () => {
    let lost = true;
    const calls = backend(twoItems(), undefined, (call) => {
      if (!sentAccept(call)) {
        return failure(409, 'REVIEW_CONFIRMATION_REQUIRED', {
          reviewNotice: REVIEW_NOTICE,
          reviewItemNos: [2],
        });
      }
      if (lost) {
        lost = false;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return json(201, revised('IN_REVIEW'));
    });
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    // 미리보기를 받기 전에 눌러 서버가 확인을 요구한다
    fireEvent.click(save(dialog));
    await confirmReview();
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );

    fireEvent.click(save(dialog));

    expect(
      await screen.findByRole('heading', { name: '운영자가 확인하고 있어요' }),
    ).toBeTruthy();
    const [first, agreed, retried] = reviseCalls(calls);
    expect(first && sentAccept(first)).toBe(false);
    // 응답을 잃은 요청과 다시 보낸 요청은 키 · 본문이 같다 (서버가 저장한 첫 응답을 돌려줄 수 있다)
    expect(retried?.headers.get('Idempotency-Key')).toBe(
      agreed?.headers.get('Idempotency-Key'),
    );
    expect(retried?.body).toEqual(agreed?.body);
    expect(retried && sentAccept(retried)).toBe(true);
  });

  it('연결이 끊기면 알리고, 같은 조건은 같은 키로 다시 보낸다', async () => {
    let fail = true;
    const calls = backend(twoItems(), undefined, () =>
      fail
        ? Promise.reject(new TypeError('Failed to fetch'))
        : json(201, revised()),
    );
    const dialog = await openDialog();
    await changeSecondItem(dialog);

    fireEvent.click(save(dialog));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );

    fail = false;
    fireEvent.click(save(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [first, second] = reviseCalls(calls);
    expect(second?.headers.get('Idempotency-Key')).toBe(
      first?.headers.get('Idempotency-Key'),
    );
  });

  it('비회원이 운영자 확인으로 넘어가는 조건을 받으려 하면(401) 로그인으로 보낸다', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, twoItems()),
      'GET /api/v1/materials': () => json(200, { items: catalog.materials }),
      'GET /api/v1/finishes': () => json(200, { items: catalog.finishes }),
      [ESTIMATE]: () => json(200, estimate(30000)),
      [REVISE]: (call) =>
        sentAccept(call)
          ? failure(401, 'LOGIN_REQUIRED', { reason: 'REVIEW_REQUIRED' })
          : failure(409, 'REVIEW_CONFIRMATION_REQUIRED'),
      // 비회원이라 refresh 쿠키가 없다
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const dialog = await openDialog();
    await changeSecondItem(dialog);
    fireEvent.click(save(dialog));
    await confirmReview();

    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(push.mock.calls[0]?.[0]).toBe(
      '/login?next=%2Fquotes%2FQ-1&reason=review',
    );
  });
});
