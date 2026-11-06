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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1',
}));

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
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
    items: quote.items,
    summary: { ...quote.summary, totalWithVat },
    reviewRequired: false,
    reviewItemNos: [],
    reviewNotice: null,
    ...review,
  };
}

function backend(
  quote: Quote,
  onEstimate: (call: BackendCall) => Response = () =>
    json(200, estimate(30000)),
) {
  setAccessToken('token');
  return fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'GET /api/v1/materials': () => json(200, { items: catalog.materials }),
    'GET /api/v1/finishes': () => json(200, { items: catalog.finishes }),
    [ESTIMATE]: onEstimate,
  });
}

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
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
    expect(
      within(dialog).getByText('이 품목 금액').nextSibling?.textContent,
    ).toBe('12,593원');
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

  it('금액 자세히는 본문 맨 아래에 펼치고 합계를 되풀이하지 않는다. 펼친 채 Esc를 누르면 대화상자를 닫는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    const toggle = within(dialog).getByRole('button', { name: '금액 자세히' });

    fireEvent.click(toggle);

    const detail = within(dialog).getByRole('region', { name: '금액 자세히' });
    expect(toggle.getAttribute('aria-controls')).toBe(detail.id);
    // 대화상자 안 상자는 테두리 없이 옅은 바탕 (docs/ui-rules.md 3.2)
    expect(detail.className).toContain('bg-secondary');
    expect(detail.className).not.toContain('border');
    expect(within(detail).getByText('part-1.stl')).toBeTruthy();
    // 합계 · 예상 납기는 아래 줄에 늘 보이니 자세히에는 없다
    expect(within(detail).queryByText('합계')).toBeNull();
    expect(within(detail).queryByText(/예상 납기/)).toBeNull();
    // 본문 칸이라 다른 곳을 눌러도 닫히지 않는다
    fireEvent.pointerDown(
      within(dialog).getByRole('radio', { name: '스탠다드 그레이' }),
    );
    expect(
      within(dialog).getByRole('region', { name: '금액 자세히' }),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '금액 접기' }));
    expect(
      within(dialog).queryByRole('region', { name: '금액 자세히' }),
    ).toBeNull();

    fireEvent.click(
      within(dialog).getByRole('button', { name: '금액 자세히' }),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('재질을 바꾸면 그 재질에서 못 쓰는 후처리 · 고정밀은 고를 수 없고, 바꾼 조건으로 다시 계산한다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();
    fireEvent.click(
      await within(dialog).findByRole('checkbox', { name: '도색 +2일' }),
    );
    expect(
      within(dialog).getByRole('checkbox', {
        name: '고정밀 출력 (0.05mm 적층)',
      }),
    ).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole('radio', { name: '고강도(Tough)' }),
    );

    // 고강도는 연마만 되고 고정밀(0.05mm)이 없다 (test-interpret.ts 재질 목록)
    expect(within(dialog).getByText('도색 불가')).toBeTruthy();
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
          name: '고강도(Tough)',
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

  it('저장은 준비 중: 다음 차수 견적 받기를 누를 수 없고 까닭을 읽어 준다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    const save = within(dialog).getByRole('button', {
      name: '3차 견적 받기 · 준비 중',
    });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(save.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      document.getElementById(save.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe('지금은 바뀐 금액만 볼 수 있어요');
  });

  it('모든 품목에 적용하면 바뀐 품목을 표시하고, 바꾼 품목만 보내 합계와 차이를 다시 보인다', async () => {
    const calls = backend(twoItems());
    const dialog = await openDialog();

    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

    expect(tab(dialog, '02 part-2.stl', '바뀜')).toBeTruthy();
    // 오르면 경고색. 좁은 화면에서도 접지 않는 줄이다
    expect(
      (
        await within(dialog).findByText(
          '지금보다 2,280원 올라요',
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
    // 모두 같은 조건이 되면 더 누를 필요가 없다
    expect(
      (
        within(dialog).getByRole('button', {
          name: '모든 품목에 적용',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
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

    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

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
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );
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

  it('유효기간이 지났으면(410) 만료 안내와 새 견적 받기로 바꾼다', async () => {
    backend(twoItems(), () => apiError(410, 'QUOTE_EXPIRED'));
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

    expect(
      (await within(dialog).findByRole('alert', {}, AFTER_ESTIMATE))
        .textContent,
    ).toBe('유효기간이 지난 견적이에요. 새 견적을 받아주세요.');
    expect(
      within(dialog)
        .getByRole('link', { name: '새 견적 받기' })
        .getAttribute('href'),
    ).toBe('/quote/new');
    expect(within(dialog).queryByText('바꾼 견적 합계')).toBeNull();
    // 바꿀 수 없으니 잠긴 탭 · 재질 칸을 보이지 않는다
    expect(within(dialog).queryByRole('list', { name: '품목' })).toBeNull();
    expect(within(dialog).queryByRole('radio')).toBeNull();
  });

  it('그사이 견적 상태가 바뀌었으면(409) 견적서를 다시 불러오게 한다', async () => {
    const calls = backend(twoItems(), () =>
      apiError(409, 'QUOTE_NOT_EDITABLE'),
    );
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

    const reload = await within(dialog).findByRole(
      'button',
      { name: '견적서 다시 불러오기' },
      AFTER_ESTIMATE,
    );
    // 본문이 안내로 바뀌어 할 일이 이것 하나라 꽉 찬 파랑 (docs/ui-rules.md 2.1)
    expect(reload.dataset.variant).toBe('primary');
    fireEvent.click(reload);

    expect(
      await screen.findByRole('button', { name: '조건 바꾸기' }),
    ).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2);
  });

  it('바꾼 게 있으면 닫기 전에 한 번 묻고, 계속 바꾸기를 누르면 바꾼 조건이 남는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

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
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );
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

  it('바꾼 게 없으면 묻지 않고 바로 닫는다', async () => {
    backend(twoItems());
    const dialog = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('이 품목 되돌리기는 바꾼 품목에만 보이고, 누르면 그 품목만 견적서 조건으로 돌아간다', async () => {
    backend(twoItems());
    const dialog = await openDialog();
    expect(
      within(dialog).queryByRole('button', { name: '이 품목 되돌리기' }),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );
    fireEvent.click(tab(dialog, '02 part-2.stl', '바뀜'));

    fireEvent.click(
      within(dialog).getByRole('button', { name: '이 품목 되돌리기' }),
    );

    expect(tab(dialog, '02 part-2.stl')).toBeTruthy();
    expect(
      (
        within(dialog).getByRole('radio', {
          name: '고강도(Tough)',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      within(dialog).queryByRole('button', { name: '이 품목 되돌리기' }),
    ).toBeNull();
    // 다 되돌렸으니 닫을 때 묻지 않는다
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('납기가 바뀌면 금액 차이 옆에 알리고, 자세히에 품목별 금액 차이를 보인다', async () => {
    const quote = twoItems();
    backend(quote, () => {
      const result = estimate(30000);
      return json(200, {
        ...result,
        items: result.items.map((item) =>
          item.itemNo === 2 && item.price
            ? { ...item, price: { ...item.price, lineTotal: 15000 } }
            : item,
        ),
        summary: { ...result.summary, expectedDueDate: '2026-11-08' },
      });
    });
    const dialog = await openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '모든 품목에 적용' }),
    );

    // 견적서 예상 납기는 2026-11-06 (test-quote-sheet.ts)
    expect(
      (await within(dialog).findByText('납기 2일 늦어요', {}, AFTER_ESTIMATE))
        .className,
    ).toContain('text-warning');
    fireEvent.click(
      within(dialog).getByRole('button', { name: '금액 자세히' }),
    );
    // 품목 2만 12,593원 → 15,000원. 그대로인 품목 1에는 적지 않는다
    expect(within(dialog).getByText('+2,407원')).toBeTruthy();
    expect(within(dialog).queryByText('+0원')).toBeNull();
  });

  it('품목이 하나면 품목 탭과 모든 품목에 적용이 없다', async () => {
    backend(quoteSheetFixture());
    const dialog = await openDialog();

    expect(within(dialog).queryByRole('list', { name: '품목' })).toBeNull();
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
