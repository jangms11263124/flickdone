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
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type { DraftQuoteItem } from '../api/quotes-api';
import type { ChoicePriceContext } from '../hooks/use-choice-prices';
import {
  MATERIAL_PRICE_COOLDOWN_MS,
  MATERIAL_PRICE_DELAY_MS,
  MATERIAL_PRICE_RETRY_MS,
  type MaterialPriceCache,
} from '../hooks/use-material-prices';
import { draftQuote, materials } from '../utils/test-interpret';
import { foldedMaterials, MaterialRows } from './material-rows';

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
/** 그 재질로 만들 때의 견적 합계(부가세 포함). 재질 금액은 summary.totalWithVat를 쓴다 (S15P31D110-330) */
const TOTAL: Record<string, number> = {
  STD_GREY: 20_000,
  STD_WHITE: 21_000,
  TOUGH: 28_000,
  CLEAR: 22_000,
};

/** 스탠다드 그레이 2개 · 도색 · 고정밀(0.05mm) */
const item = (): DraftQuoteItem => draftQuote().items[0]!;

/** 다른 품목 없이 부른다 (파일 하나) */
const ALONE: ChoicePriceContext = { others: [], key: '[]', waiting: false };

/** 보낸 재질에 맞춰 견적 합계를 돌려준다. 품목 금액(부가세 전)은 쓰지 않는다 */
function priced(call: BackendCall, partial = false) {
  const body = call.body as {
    items: { itemNo: number; materialCode: string }[];
  };
  const sent = body.items[0]!;
  return json(200, {
    items: [{ itemNo: sent.itemNo, price: { lineTotal: 1 } }],
    summary: { totalWithVat: TOTAL[sent.materialCode], partial },
  });
}

function show(props: Partial<Parameters<typeof MaterialRows>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <MaterialRows
      quoteNo="Q-1"
      item={item()}
      materials={materials}
      onChange={onChange}
      priceable
      priceContext={ALONE}
      {...props}
    />,
  );
  return onChange;
}

/** 재질을 기다리는 1초와 응답을 흘려보낸다 */
async function settle(ms = MATERIAL_PRICE_DELAY_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

describe('foldedMaterials', () => {
  it('목록 앞 세 개를 보이고, 고른 재질이 그 밖이면 셋째 자리를 바꾼다', () => {
    expect(foldedMaterials(materials, 'STD_WHITE').map((m) => m.code)).toEqual([
      'STD_GREY',
      'STD_WHITE',
      'TOUGH',
    ]);
    expect(foldedMaterials(materials, 'CLEAR').map((m) => m.code)).toEqual([
      'STD_GREY',
      'STD_WHITE',
      'CLEAR',
    ]);
    expect(foldedMaterials(materials, null)).toHaveLength(3);
  });
});

describe('MaterialRows', () => {
  it('세 줄을 보이고 다른 재질 보기로 나머지를 펼치고 접는다', () => {
    fakeBackend({ [ESTIMATE]: priced });
    show({ priceable: false });

    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('group', { name: '재질' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다른 재질 보기' }));
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    expect(
      screen
        .getByRole('button', { name: '재질 접기' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '재질 접기' }));
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });

  it('고른 줄은 체크되고 다른 줄을 고르면 그 재질에서 못 쓰는 후처리 · 적층 두께를 뺀다', () => {
    fakeBackend({ [ESTIMATE]: priced });
    const onChange = show({ priceable: false });

    expect(
      (
        screen.getByRole('radio', {
          name: '스탠다드 그레이',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: '고강도(Tough)' }));
    expect(onChange).toHaveBeenCalledWith({
      materialCode: 'TOUGH',
      finishCodes: [],
      layerHeightMm: null,
    });
  });

  it('조건을 멈추고 1초 뒤 보이는 줄만 그 재질일 때 견적 합계를 부르고, 고른 재질은 합계 · 다른 재질은 차이로 적는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    show();

    expect(screen.getAllByText('계산 중')).toHaveLength(3);
    await settle(MATERIAL_PRICE_DELAY_MS - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    await settle(1);

    expect(countCalls(calls, ESTIMATE)).toBe(3);
    const tough = within(
      screen.getByRole('radio', { name: /^고강도\(Tough\)/ }).closest('label')!,
    );
    // 고른 스탠다드 그레이는 합계(20,000원), 고강도는 그 차이 (S15P31D110-345)
    expect(screen.getByText('20,000원')).toBeTruthy();
    expect(tough.getByText('+8,000원')).toBeTruthy();
    // 기준 글은 화면에 쓰지 않고(아래 바 합계 · + · −가 말해 준다) 화면 읽기에서만 재질마다 설명으로 읽는다
    const basis = screen.getByText(
      '고른 재질은 예상 금액 합계, 다른 재질은 바뀌는 금액 · 부가세 포함',
    );
    expect(basis.className).toContain('sr-only');
    expect(
      screen
        .getByRole('radio', { name: /^고강도\(Tough\)/ })
        .getAttribute('aria-describedby'),
    ).toContain(basis.id);
    // 고강도는 도색 · 고정밀을 못 써서 빼고 부른다
    const sent = calls
      .filter((c) => `${c.method} ${c.path}` === ESTIMATE)
      .map((c) => (c.body as { items: unknown[] }).items[0]);
    expect(sent).toContainEqual({
      itemNo: 1,
      materialCode: 'TOUGH',
      quantity: 2,
      finishCodes: [],
      layerHeightMm: null,
    });

    // 펼치면 새로 보이는 줄만 부른다
    fireEvent.click(screen.getByRole('button', { name: '다른 재질 보기' }));
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(4);
    expect(screen.getByText('+2,000원')).toBeTruthy();
  });

  it('분석이 끝나지 않았거나 수량이 없으면 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    show({ priceable: false });
    await settle();
    cleanup();
    show({
      item: { ...item(), options: { ...item().options, quantity: null } },
    });
    await settle();

    expect(countCalls(calls, ESTIMATE)).toBe(0);
    expect(screen.queryByText('계산 중')).toBeNull();
    expect(screen.queryByText(/부가세 포함/)).toBeNull();
  });

  it('호출 한도(429)면 금액을 비우고 1분 뒤에 다시 부른다', async () => {
    let limited = true;
    const calls = fakeBackend({
      [ESTIMATE]: (call) =>
        limited ? apiError(429, 'RATE_LIMITED') : priced(call),
    });
    show();
    await settle();

    expect(countCalls(calls, ESTIMATE)).toBe(3);
    expect(screen.queryByText('계산 중')).toBeNull();
    expect(screen.queryByText(/원$/)).toBeNull();

    limited = false;
    await settle(MATERIAL_PRICE_COOLDOWN_MS - 1000);
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    await settle(1000);
    expect(countCalls(calls, ESTIMATE)).toBe(6);
    expect(screen.getByText('+8,000원')).toBeTruthy();
  });

  it('금액을 받지 못하면(실패 · price=null) 그 줄을 비우고 3초 뒤 한 번만 다시 부른다', async () => {
    let toughFails = 0;
    const calls = fakeBackend({
      [ESTIMATE]: (call) => {
        const code = (call.body as { items: { materialCode: string }[] })
          .items[0]!.materialCode;
        if (code === 'TOUGH') {
          toughFails += 1;
          return apiError(500, 'INTERNAL');
        }
        // 서버만 아직 분석 중이면 금액 없이 답한다
        if (code === 'STD_WHITE' && countCalls(calls, ESTIMATE) <= 3)
          return json(200, { items: [{ itemNo: 1, price: null }] });
        return priced(call);
      },
    });
    show();
    await settle();

    expect(screen.getByText('20,000원')).toBeTruthy();
    const row = (name: RegExp) =>
      within(screen.getByRole('radio', { name }).closest('label')!);
    expect(row(/^고강도\(Tough\)/).queryByText(/원$|계산 중/)).toBeNull();
    expect(row(/^스탠다드 화이트/).queryByText(/원$|계산 중/)).toBeNull();

    await settle(MATERIAL_PRICE_RETRY_MS);
    expect(countCalls(calls, ESTIMATE)).toBe(5);
    expect(row(/^스탠다드 화이트/).getByText('+1,000원')).toBeTruthy();
    // 한 번 더 실패하면 그대로 비워 두고 더 부르지 않는다
    await settle(MATERIAL_PRICE_COOLDOWN_MS);
    expect(toughFails).toBe(2);
    expect(countCalls(calls, ESTIMATE)).toBe(5);
  });

  it('다시 부르기를 기다리는 동안 줄이 사라지면(데스크톱으로 바뀜 등) 타이머를 끊고 더 부르지 않는다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => apiError(500, 'INTERNAL'),
    });
    show();
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    // 3초 뒤 다시 부르려고 걸어 둔 타이머가 있다
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    cleanup();
    expect(vi.getTimerCount()).toBe(0);
    await settle(MATERIAL_PRICE_RETRY_MS);
    expect(countCalls(calls, ESTIMATE)).toBe(3);
  });

  it('응답이 줄이 사라진 뒤에 와도 다시 부르기 타이머를 새로 걸지 않는다', async () => {
    let answer: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    show();
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBeGreaterThan(0);

    cleanup();
    await act(async () => {
      answer(apiError(500, 'INTERNAL'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('고른 재질은 합계 미리보기 금액을 쓰고 따로 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    show({ selectedPrice: { kind: 'price', amount: 19_500, partial: false } });
    await settle();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(sentMaterials(calls)).toEqual(['STD_WHITE', 'TOUGH']);
    expect(screen.getByText('19,500원')).toBeTruthy();
    // 다른 재질은 고른 재질 합계와의 차이
    expect(screen.getByText('+1,500원')).toBeTruthy();
    expect(screen.getByText('+8,500원')).toBeTruthy();
  });

  it('다른 품목 조건을 함께 보내고, 다른 품목이 바뀌면 다시 부른다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    const cache: MaterialPriceCache = new Map();
    const other = {
      itemNo: 2,
      materialCode: 'STD_WHITE',
      quantity: 3,
      finishCodes: [],
      layerHeightMm: null,
    };
    show({
      priceCache: cache,
      priceContext: { others: [other], key: 'a', waiting: false },
    });
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    const sent = calls.find((c) => `${c.method} ${c.path}` === ESTIMATE)!;
    expect((sent.body as { items: unknown[] }).items[1]).toEqual(other);

    // 다른 품목이 그대로면 다시 부르지 않고, 바뀌면 합계가 달라져 다시 부른다
    cleanup();
    show({
      priceCache: cache,
      priceContext: { others: [other], key: 'a', waiting: false },
    });
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    cleanup();
    show({
      priceCache: cache,
      priceContext: {
        others: [{ ...other, quantity: 4 }],
        key: 'b',
        waiting: false,
      },
    });
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(6);
  });

  it('다른 파일이 분석 중이면 재질 금액을 부르지 않고 끝나면 알려 준다고 적는다 (미리보기 한도를 아끼려고)', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    show({
      priceContext: { ...ALONE, waiting: true },
      selectedPrice: { kind: 'price', amount: 19_500, partial: true },
    });
    await settle();

    expect(countCalls(calls, ESTIMATE)).toBe(0);
    expect(screen.queryByText(/원$|계산 중/)).toBeNull();
    expect(
      screen.getByText('다른 파일 분석이 끝나면 재질 금액을 알려드려요'),
    ).toBeTruthy();
    expect(screen.queryByText(/부가세 포함/)).toBeNull();
  });

  it('칩에서 금액 줄이 없으면(다른 파일 분석을 기다림) 빈 자리를 남기지 않고 칩을 낮추고, 금액이 오면 두 줄 높이(52px)로 둔다', async () => {
    fakeBackend({ [ESTIMATE]: priced });
    show({ layout: 'chips', priceContext: { ...ALONE, waiting: true } });
    await settle();
    const chip = (name: string) =>
      screen.getByRole('radio', { name }).closest('label')!;
    expect(chip('스탠다드 화이트').className).toContain('min-h-12');
    expect(chip('스탠다드 화이트').className).not.toContain('min-h-13');

    cleanup();
    show({
      layout: 'chips',
      selectedPrice: { kind: 'price', amount: 19_500, partial: false },
    });
    await settle();
    expect(chip('스탠다드 화이트').className).toContain('min-h-13');
  });

  it('금액을 정하지 못한 다른 파일이 빠진 합계면 지금까지 합계라고 적는다', async () => {
    fakeBackend({ [ESTIMATE]: (call) => priced(call, true) });
    show();
    await settle();
    expect(screen.getByText('+8,000원')).toBeTruthy();
    expect(
      screen.getByText(
        '고른 재질은 지금까지 예상 금액, 다른 재질은 바뀌는 금액 · 부가세 포함',
      ),
    ).toBeTruthy();
  });

  it('받은 금액은 화면이 들고 있어 품목을 바꿔 다시 그려도 다시 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: priced });
    const cache: MaterialPriceCache = new Map();
    show({ priceCache: cache });
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(3);

    cleanup();
    show({ priceCache: cache });
    expect(screen.getByText('+8,000원')).toBeTruthy();
    expect(screen.queryByText('계산 중')).toBeNull();
    await settle();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
  });
});

/** 재질 금액으로 부른 재질 (부른 순서) */
function sentMaterials(calls: BackendCall[]) {
  return calls
    .filter((c) => `${c.method} ${c.path}` === ESTIMATE)
    .map(
      (c) =>
        (c.body as { items: { materialCode: string }[] }).items[0]!
          .materialCode,
    );
}
