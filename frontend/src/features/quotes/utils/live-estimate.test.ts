import { describe, expect, it } from 'vitest';
import type {
  DraftQuoteItem,
  QuoteEstimate,
  QuoteEstimateItem,
} from '../api/quotes-api';
import type { EstimatePreviewState } from '../hooks/use-estimate-preview';
import {
  isServerAnalyzing,
  itemEstimateView,
  itemSignature,
  totalEstimateView,
} from './live-estimate';

function item(itemNo: number, quantity = 5): DraftQuoteItem {
  return {
    itemNo,
    file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
    draftOptions: null,
    options: {
      materialCode: 'STD_GREY',
      quantity,
      finishCodes: [],
      layerHeightMm: null,
    },
  };
}

const PRICE = {
  unitPrice: 4000,
  quantityDiscountRate: 1,
  lineFixedCost: 2000,
  lineTotal: 22_000,
};

function line(
  itemNo: number,
  price: QuoteEstimateItem['price'] = PRICE,
): QuoteEstimateItem {
  return {
    itemNo,
    file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
    analysis: { status: 'SUCCEEDED' },
    calcStatus: price ? 'COMPUTED' : 'NOT_COMPUTED',
    pricingSource: price ? 'ENGINE' : null,
    options: {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: [],
      layerHeightMm: 0.1,
      orientation: 'ORIGINAL',
    },
    price,
    itemTotalWithVat: null,
    leadTimeBusinessDays: 3,
    dfm: { verdict: 'PASS', checks: [] },
  };
}

/** 서버가 아직 분석 중이라 계산하지 않은 품목 */
function analyzingLine(itemNo: number): QuoteEstimateItem {
  return { ...line(itemNo, null), analysis: { status: 'RUNNING' } };
}

const SUMMARY: QuoteEstimate['summary'] = {
  itemsTotal: 44_000,
  total: 44_000,
  vat: 4400,
  totalWithVat: 48_400,
  minimumOrderMet: true,
  shortfallKrw: 0,
  leadTimeBusinessDays: 3,
  expectedDueDate: '2026-11-06',
  partial: false,
};

/** 품목 1 · 2를 계산한 미리보기 상태. 계산한 조건은 수량 5. 서버가 분석 중이라고 한 품목은 lines에서 읽는다 */
function state(
  overrides: Partial<EstimatePreviewState> = {},
  lines = [line(1), line(2)],
): EstimatePreviewState {
  const analyzingItemNos = new Set(
    lines.filter(isServerAnalyzing).map((l) => l.itemNo),
  );
  return {
    preview: null,
    known: true,
    checkFailed: false,
    check: () => Promise.resolve(null),
    result: {
      estimate: {
        currency: 'KRW',
        items: lines,
        summary: SUMMARY,
        reviewRequired: false,
        reviewItemNos: [],
        reviewNotice: null,
        reviewReasons: [],
      },
      signatures: new Map([
        [1, itemSignature(item(1))],
        [2, itemSignature(item(2))],
      ]),
      review: null,
      analyzingItemNos,
    },
    pending: false,
    failed: false,
    analyzingItemNos,
    retry: () => undefined,
    ...overrides,
  };
}

describe('itemEstimateView', () => {
  it('계산한 조건 그대로면 그 품목 금액을 보인다', () => {
    expect(itemEstimateView(state(), item(1), 'ready')).toEqual({
      kind: 'price',
      price: PRICE,
      quantity: 5,
      updating: false,
    });
  });

  it('고객이 할 일 · 기다릴 일이 있으면 금액 대신 알린다', () => {
    expect(itemEstimateView(state(), item(1), 'needsMaterial')).toEqual({
      kind: 'text',
      text: '재질을 고르면 계산해요',
    });
    expect(itemEstimateView(state(), item(1), 'needsQuantity')).toEqual({
      kind: 'text',
      text: '수량을 정하면 계산해요',
    });
    expect(itemEstimateView(state(), item(1), 'replace')).toEqual({
      kind: 'text',
      text: '파일을 바꾸면 계산해요',
    });
    expect(itemEstimateView(state(), item(1), 'analyzing')).toEqual({
      kind: 'text',
      text: '분석 중',
    });
  });

  it('서버가 분석 중이라 계산하지 않은 품목은 금액 미정이 아니라 분석 중, 나머지 품목은 금액을 보인다', () => {
    const analyzing = state({}, [line(1), analyzingLine(2)]);
    expect(itemEstimateView(analyzing, item(2), 'checkFailed')).toEqual({
      kind: 'text',
      text: '분석 중',
    });
    expect(itemEstimateView(analyzing, item(1), 'ready')).toEqual(
      expect.objectContaining({ kind: 'price', price: PRICE }),
    );
  });

  it('금액을 정하지 못한 품목(price=null)은 0원이 아니라 미정', () => {
    const undecided = state({}, [line(1), line(2, null)]);
    expect(itemEstimateView(undecided, item(2), 'review')).toEqual({
      kind: 'undecided',
    });
  });

  it('조건을 바꿔 다시 계산하는 동안은 앞 금액을 흐리게, 처음이면 계산하는 중', () => {
    const pending = state({ known: false, pending: true });
    expect(itemEstimateView(pending, item(1, 6), 'ready')).toEqual(
      expect.objectContaining({ kind: 'price', updating: true }),
    );
    expect(
      itemEstimateView(
        state({ known: false, pending: true, result: null }),
        item(1),
        'ready',
      ),
    ).toEqual({ kind: 'text', text: '계산하는 중' });
  });

  it('조건이 그대로인 품목은 다른 값을 다시 계산하는 동안에도 금액을 그대로 보인다', () => {
    const pending = state({ known: false, pending: true });
    expect(itemEstimateView(pending, item(2), 'ready')).toEqual(
      expect.objectContaining({ kind: 'price', updating: false }),
    );
  });

  it('다른 파일을 바꿔야 해 부를 수 없으면, 조건이 그대로인 품목만 금액을 남긴다', () => {
    const blocked = state({ known: false });
    expect(itemEstimateView(blocked, item(1), 'ready')).toEqual(
      expect.objectContaining({ kind: 'price', updating: false }),
    );
    expect(itemEstimateView(blocked, item(1, 6), 'ready')).toEqual({
      kind: 'text',
      text: '다른 파일을 바꾸면 계산해요',
    });
  });

  it('계산하지 못했으면 알린다', () => {
    expect(
      itemEstimateView(
        state({ known: false, failed: true }),
        item(1, 6),
        'ready',
      ),
    ).toEqual({ kind: 'text', text: '계산하지 못했어요' });
  });
});

describe('totalEstimateView', () => {
  it('지금 값의 결과면 합계와 파일별 금액(금액 자세히)을 보인다', () => {
    expect(totalEstimateView(state())).toEqual({
      kind: 'total',
      summary: SUMMARY,
      undecided: 0,
      lines: [
        { itemNo: 1, name: '1.stl', lineTotal: 22_000 },
        { itemNo: 2, name: '2.stl', lineTotal: 22_000 },
      ],
      updating: false,
    });
  });

  it('금액을 정하지 못한 파일은 금액 없이, 이름이 없는 파일은 이름 없는 파일로 준다', () => {
    const nameless = {
      ...line(2, null),
      file: { fileId: 'fil_2', name: null },
    };
    expect(totalEstimateView(state({}, [line(1), nameless]))).toEqual(
      expect.objectContaining({
        lines: [
          { itemNo: 1, name: '1.stl', lineTotal: 22_000 },
          { itemNo: 2, name: '이름 없는 파일', lineTotal: null },
        ],
      }),
    );
  });

  it('금액을 정하지 못한 품목 수를 함께 준다', () => {
    expect(totalEstimateView(state({}, [line(1), line(2, null)]))).toEqual(
      expect.objectContaining({ undecided: 1 }),
    );
  });

  it('다시 계산하는 동안은 앞 합계를 흐리게, 처음이면 계산하는 중', () => {
    expect(totalEstimateView(state({ known: false, pending: true }))).toEqual(
      expect.objectContaining({ kind: 'total', updating: true }),
    );
    expect(
      totalEstimateView(state({ known: false, pending: true, result: null })),
    ).toEqual({ kind: 'text', text: '계산하는 중' });
  });

  it('분석 중인 품목은 빼고 합한 합계를 미정으로 세어 보인다', () => {
    expect(totalEstimateView(state({}, [line(1), analyzingLine(2)]))).toEqual(
      expect.objectContaining({
        kind: 'total',
        undecided: 1,
        lines: [
          { itemNo: 1, name: '1.stl', lineTotal: 22_000 },
          { itemNo: 2, name: '2.stl', lineTotal: null },
        ],
      }),
    );
  });

  it('금액이 있는 품목이 하나도 없으면 0원 합계 대신 감춘다', () => {
    const waiting = [line(1, null), analyzingLine(2)];
    expect(totalEstimateView(state({}, waiting))).toBeNull();
    expect(
      totalEstimateView(state({ known: false, pending: true }, waiting)),
    ).toBeNull();
    // 운영자가 정하는 품목만 있어도 같다
    expect(
      totalEstimateView(state({}, [line(1, null), line(2, null)])),
    ).toBeNull();
  });

  it('실패 · 부르지 않음', () => {
    expect(totalEstimateView(state({ known: false, failed: true }))).toEqual({
      kind: 'failed',
    });
    // 계산할 수 있는 파일이 없거나 바꿔야 할 파일이 있어 부르지 않았으면 보이지 않는다
    expect(totalEstimateView(state({ known: false }))).toBeNull();
  });
});
