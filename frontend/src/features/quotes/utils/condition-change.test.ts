import { describe, expect, it } from 'vitest';
import type { QuoteEstimate } from '../api/quotes-api';
import {
  allSame,
  applyToAll,
  changedItemNos,
  changeItem,
  dueChange,
  estimateBody,
  initialDraft,
  itemPriceView,
  revertItem,
  revisionBody,
  totalChange,
  totalView,
  type ConditionEstimate,
} from './condition-change';
import { materials as MATERIALS } from './test-interpret';
import { quoteSheetFixture, sheetItem } from './test-quote-sheet';

/** 품목 1 · 2 (스탠다드 그레이 · 10개 · 12,593원), 합계 27,720원 */
const quote = () => quoteSheetFixture({ items: [sheetItem(1), sheetItem(2)] });

/** 미리보기 응답: 품목 1만 다른 금액 */
function estimateOf(lineTotal: number, totalWithVat: number): QuoteEstimate {
  const items = quote().items.map((item) => ({
    ...(item.itemNo === 1
      ? { ...item, price: item.price && { ...item.price, lineTotal } }
      : item),
    itemTotalWithVat: null,
  }));
  return {
    currency: 'KRW',
    items,
    summary: { ...quote().summary, totalWithVat },
    reviewRequired: false,
    reviewItemNos: [],
    reviewNotice: null,
  };
}

const IDLE: ConditionEstimate = {
  estimate: null,
  current: false,
  pending: false,
  failed: false,
};

describe('조건 바꾸기 대화상자 조건', () => {
  it('재질을 바꾸면 새 재질에서 못 쓰는 후처리 · 적층 두께를 뺀다', () => {
    const start = changeItem(
      initialDraft(quote()),
      1,
      { finishCodes: ['SANDING', 'PAINTING'], layerHeightMm: 0.05 },
      MATERIALS,
    );
    const draft = changeItem(start, 1, { materialCode: 'TOUGH' }, MATERIALS);

    expect(draft.get(1)).toMatchObject({
      materialCode: 'TOUGH',
      finishCodes: ['SANDING'],
      layerHeightMm: null,
      quantity: 10,
    });
    expect(draft.get(2)).toEqual(quote().items[1].options);
  });

  it('바꾼 품목만 미리보기에 보낸다. 적층 두께 null(기본 두께)도 그대로 보낸다', () => {
    const draft = changeItem(
      initialDraft(quote()),
      2,
      { materialCode: 'TOUGH' },
      MATERIALS,
    );

    expect(estimateBody(quote(), draft)).toEqual({
      items: [
        {
          itemNo: 2,
          materialCode: 'TOUGH',
          quantity: 10,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
      ],
    });
    expect(estimateBody(quote(), initialDraft(quote()))).toEqual({ items: [] });
  });

  it('다음 차수 견적 받기에는 바꾸지 않은 품목까지 모두 보내고, 적층 두께 null(기본 두께)도 그대로 보낸다', () => {
    const draft = changeItem(
      initialDraft(quote()),
      2,
      { materialCode: 'TOUGH' },
      MATERIALS,
    );

    expect(revisionBody(quote(), draft)).toEqual({
      baseRevisionNo: 2,
      items: [
        {
          itemNo: 1,
          materialCode: 'STD_GREY',
          quantity: 10,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
        {
          itemNo: 2,
          materialCode: 'TOUGH',
          quantity: 10,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
      ],
    });
    const defaultLayer = changeItem(
      draft,
      1,
      { layerHeightMm: null },
      MATERIALS,
    );
    expect(revisionBody(quote(), defaultLayer)?.items[0]).toMatchObject({
      itemNo: 1,
      layerHeightMm: null,
    });
  });

  it('재질 · 수량이 빈 품목이 있으면 다음 차수 견적을 보낼 수 없다 (빼고 보내면 그 품목이 견적서에서 빠진다)', () => {
    const blank = sheetItem(2);
    const sheet = quoteSheetFixture({
      items: [
        sheetItem(1),
        { ...blank, options: { ...blank.options, materialCode: null } },
      ],
    });

    expect(revisionBody(sheet, initialDraft(sheet))).toBeNull();
  });

  it('후처리는 고른 순서와 상관없이 견적서와 같으면 바꾸지 않은 것으로 본다', () => {
    const sheet = quoteSheetFixture({
      items: [
        {
          ...sheetItem(1),
          options: {
            ...sheetItem(1).options,
            finishCodes: ['SANDING', 'PAINTING'],
          },
        },
      ],
    });
    const draft = changeItem(
      initialDraft(sheet),
      1,
      { finishCodes: ['PAINTING', 'SANDING'] },
      MATERIALS,
    );

    expect(changedItemNos(sheet, draft).size).toBe(0);
  });

  it('모든 품목에 적용하면 고른 품목의 재질 · 수량 · 후처리 · 적층 두께를 옮긴다', () => {
    const draft = changeItem(
      initialDraft(quote()),
      1,
      { materialCode: 'TOUGH', quantity: 3 },
      MATERIALS,
    );
    expect(allSame(draft)).toBe(false);

    const applied = applyToAll(draft, 1);

    expect(applied.get(2)).toMatchObject({
      materialCode: 'TOUGH',
      quantity: 3,
    });
    expect(allSame(applied)).toBe(true);
    expect([...changedItemNos(quote(), applied)]).toEqual([1, 2]);
  });
});

describe('조건 바꾸기 금액', () => {
  it('바꾸기 전에는 견적서 금액과 합계를 그대로 보인다', () => {
    expect(itemPriceView(IDLE, quote(), 1, false)).toMatchObject({
      kind: 'price',
      price: { lineTotal: 12593 },
      updating: false,
    });
    expect(totalView(IDLE, quote(), false)).toMatchObject({
      kind: 'total',
      summary: { totalWithVat: 27720 },
      updating: false,
    });
    expect(totalChange(IDLE, quote(), false)).toBeNull();
  });

  it('바꾸면 처음 계산하는 동안 견적서 금액을 흐리게 두고, 받으면 미리보기 금액과 차이를 보인다', () => {
    const pending = { ...IDLE, pending: true };
    expect(itemPriceView(pending, quote(), 1, true)).toMatchObject({
      price: { lineTotal: 12593 },
      updating: true,
    });
    expect(totalView(pending, quote(), true)).toMatchObject({ updating: true });
    expect(totalChange(pending, quote(), true)).toBeNull();

    const received = {
      ...IDLE,
      estimate: estimateOf(20000, 35000),
      current: true,
    };
    expect(itemPriceView(received, quote(), 1, true)).toMatchObject({
      price: { lineTotal: 20000 },
      updating: false,
    });
    expect(totalView(received, quote(), true)).toMatchObject({
      summary: { totalWithVat: 35000 },
      updating: false,
    });
    expect(totalChange(received, quote(), true)).toBe(7280);
  });

  it('다시 바꾸면 앞 미리보기 금액을 흐리게 두고, 견적서 조건으로 돌아오면 견적서 금액을 보인다', () => {
    const stale = {
      ...IDLE,
      estimate: estimateOf(20000, 35000),
      pending: true,
    };
    expect(itemPriceView(stale, quote(), 1, true)).toMatchObject({
      price: { lineTotal: 20000 },
      updating: true,
    });
    expect(totalView(stale, quote(), false)).toMatchObject({
      summary: { totalWithVat: 27720 },
      updating: false,
    });
  });

  it('바꾼 품목을 보낼 수 없어 부르지 않으면(재질이 빈 품목) 계산하는 중으로 두지 않는다', () => {
    expect(itemPriceView(IDLE, quote(), 1, true)).toMatchObject({
      price: { lineTotal: 12593 },
      updating: false,
    });
    expect(totalView(IDLE, quote(), true)).toMatchObject({ updating: false });
  });

  it('이 품목 되돌리기는 그 품목만 견적서 조건으로 돌린다', () => {
    const changed = applyToAll(
      changeItem(initialDraft(quote()), 1, { quantity: 3 }, MATERIALS),
      1,
    );

    const reverted = revertItem(changed, quote(), 2);

    expect(reverted.get(2)).toEqual(quote().items[1].options);
    expect(reverted.get(1)?.quantity).toBe(3);
  });

  it('지금 조건의 결과를 받으면 품목별 금액 차이를 붙이고, 그대로인 품목은 0', () => {
    const received = {
      ...IDLE,
      estimate: estimateOf(20000, 35000),
      current: true,
    };
    const view = totalView(received, quote(), true);

    expect(view?.kind === 'total' && view.lines.map((l) => l.change)).toEqual([
      7407, 0,
    ]);
    const pending = totalView(
      { ...received, current: false, pending: true },
      quote(),
      true,
    );
    expect(
      pending?.kind === 'total' && pending.lines.map((l) => l.change),
    ).toEqual([null, null]);
  });

  it('금액을 정하지 못한 품목을 뺀 합계(partial)면 견적서와 차이를 말하지 않는다', () => {
    const partial = estimateOf(20000, 20000);
    partial.summary = { ...partial.summary, partial: true };

    expect(
      totalChange({ ...IDLE, estimate: partial, current: true }, quote(), true),
    ).toBeNull();
  });

  it('납기 차이는 달력 날짜로 세고, 금액을 정하지 못한 품목이 있으면 알리지 않는다', () => {
    const later = estimateOf(20000, 35000);
    later.summary = { ...later.summary, expectedDueDate: '2026-11-09' };
    const received = { ...IDLE, estimate: later, current: true };

    expect(dueChange(received, quote(), true)).toBe(3);
    expect(
      dueChange({ ...received, current: false }, quote(), true),
    ).toBeNull();
    later.summary = { ...later.summary, partial: true };
    expect(dueChange(received, quote(), true)).toBeNull();
  });

  it('계산하지 못하면 품목 금액 대신 안내, 합계는 다시 계산하기', () => {
    const failed = { ...IDLE, failed: true };
    expect(itemPriceView(failed, quote(), 1, true)).toEqual({
      kind: 'text',
      text: '계산하지 못했어요',
    });
    expect(totalView(failed, quote(), true)).toEqual({ kind: 'failed' });
  });
});
