// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  dfmCheck,
  quoteSheetFixture,
  sheetItem,
} from '../utils/test-quote-sheet';
import { QuoteOrder } from './quote-order';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
}));

/** 견적서를 돌려주고 주문을 받는 가짜 백엔드. 재질 · 후공정 이름은 없어 code로 보인다 */
function backend(
  quote: QuoteSheet,
  order: () => Response = () => json(201, { orderNo: 'ORD-1' }),
) {
  return fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'POST /api/v1/orders': order,
  });
}

const confirmButton = () => screen.getByRole('button', { name: '주문 확정' });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('QuoteOrder', () => {
  it('경고를 모두 체크하고 동의해야 주문 확정이 켜지고, 확인과 함께 주문한다', async () => {
    const calls = backend(
      quoteSheetFixture({
        items: [
          sheetItem(1, [
            dfmCheck({ ruleCode: 'MIN_WALL', measured: 0.5, threshold: 0.6 }),
            dfmCheck({ ruleCode: 'OVERHANG' }),
          ]),
          sheetItem(2),
        ],
      }),
    );
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 정보 확인' });
    expect(screen.getByText('02 part-2.stl은 경고가 없어요.')).toBeTruthy();
    expect(confirmButton()).toHaveProperty('disabled', true);
    expect(screen.getByRole('status').textContent).toBe(
      '경고 2개를 더 확인하면 주문을 확정할 수 있어요.',
    );

    fireEvent.click(screen.getByRole('checkbox', { name: /최소 벽 두께/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /과다 서포트/ }));
    expect(screen.getByRole('status').textContent).toBe(
      '주문 내용을 확인했다고 체크해 주세요.',
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /\[필수\]/ }));
    expect(confirmButton()).toHaveProperty('disabled', false);

    fireEvent.click(confirmButton());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-1'),
    );
    expect(calls.at(-1)?.body).toEqual({
      quoteNo: 'Q-1',
      revisionNo: 2,
      acknowledgeDfmWarnings: true,
    });
  });

  it('경고가 없으면 경고 칸을 숨기고 동의만 받는다', async () => {
    backend(quoteSheetFixture());
    render(<QuoteOrder />);

    await screen.findByRole('heading', { name: '주문 정보 확인' });
    expect(screen.queryByText('제작 경고 확인')).toBeNull();

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: '[필수] 품목 · 수량 · 금액을 확인했어요',
      }),
    );
    expect(confirmButton()).toHaveProperty('disabled', false);
  });

  it('수량 할인은 할인율로 금액이 맞을 때만 적는다 (운영자가 정한 금액은 빼기)', async () => {
    const manual = {
      ...sheetItem(2),
      pricingSource: 'MANUAL' as const,
      price: { ...sheetItem(2).price!, lineTotal: 20000 },
    };
    backend(quoteSheetFixture({ items: [sheetItem(1), manual] }));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 정보 확인' });

    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows.find((row) => row?.includes('01 part-1.stl'))).toMatch(
      /5% 할인/,
    );
    expect(rows.find((row) => row?.includes('02 part-2.stl'))).not.toMatch(
      /할인/,
    );
  });

  it.each([
    ['이미 주문한 견적', { status: 'ACCEPTED' as const }],
    [
      '최소 금액이 모자란 견적',
      {
        summary: {
          ...quoteSheetFixture().summary,
          minimumOrderMet: false,
          shortfallKrw: 800,
        },
      },
    ],
  ])('%s은 견적서로 보낸다', async (_, overrides) => {
    backend(quoteSheetFixture(overrides));
    render(<QuoteOrder />);

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/quotes/Q-1'),
    );
    expect(screen.queryByRole('button', { name: '주문 확정' })).toBeNull();
    // 옮기는 중에는 04 단계를 켜지 않는다
    expect(screen.queryByRole('list', { name: '견적 단계' })).toBeNull();
  });

  it('다시 시도할 수 있는 실패 뒤 체크를 풀면 실패 안내와 막힌 이유를 함께 보인다', async () => {
    backend(quoteSheetFixture(), () => apiError(500, 'INTERNAL_ERROR'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 정보 확인' });
    expect(screen.getByRole('list', { name: '견적 단계' })).toBeTruthy();
    const consent = screen.getByRole('checkbox', { name: /\[필수\]/ });

    fireEvent.click(consent);
    fireEvent.click(confirmButton());
    await screen.findByRole('alert');
    // '주문하는 중'이 풀린 뒤 다시 누를 수 있다
    await waitFor(() =>
      expect(confirmButton()).toHaveProperty('disabled', false),
    );

    fireEvent.click(consent);
    expect(screen.getByRole('alert').textContent).toBe(
      '주문하지 못했어요. 잠시 후 다시 시도해 주세요.',
    );
    expect(screen.getByRole('status').textContent).toBe(
      '주문 내용을 확인했다고 체크해 주세요.',
    );
  });

  it('다시 눌러도 같은 실패(리비전 바뀜) 뒤에는 주문 확정을 잠근다', async () => {
    backend(quoteSheetFixture(), () => apiError(409, 'QUOTE_REVISION_CHANGED'));
    render(<QuoteOrder />);
    await screen.findByRole('heading', { name: '주문 정보 확인' });

    fireEvent.click(screen.getByRole('checkbox', { name: /\[필수\]/ }));
    fireEvent.click(confirmButton());

    await screen.findByRole('alert');
    // '주문하는 중'이 풀린 뒤에도 잠겨 있다
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '주문하는 중' })).toBeNull(),
    );
    expect(confirmButton()).toHaveProperty('disabled', true);
  });
});
