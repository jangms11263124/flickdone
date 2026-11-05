import { describe, expect, it } from 'vitest';
import {
  ASKS_TITLE,
  FILLED_TITLE,
  NOT_FOUND_TITLE,
  SAME_TITLE,
  SUGGESTION_TITLE,
  editedSince,
  filledRows,
  itemConditionsLine,
  nothingToFill,
  pastReply,
  recommendedFields,
} from './chat-reply';
import type { AppliedChange, Ask } from './interpret';
import { applyOptionsPatch } from './item-options';
import {
  FUTURE_DATE,
  catalog,
  draftQuote,
  interpretResult,
} from './test-interpret';

const change: AppliedChange = {
  items: [
    {
      itemNo: 1,
      patch: { materialCode: 'STD_WHITE', quantity: 5, layerHeightMm: null },
      before: { materialCode: 'STD_GREY', quantity: 2, layerHeightMm: 0.05 },
    },
  ],
  dueDate: { value: FUTURE_DATE, before: null },
};

describe('filledRows', () => {
  it('희망 수령일을 맨 위에 날짜로 쓰고, 함께 빠진 고정밀은 줄로 보이지 않는다', () => {
    expect(filledRows(change, catalog)).toEqual([
      { key: 'due', itemNo: null, label: '희망 수령일', value: '11월 6일' },
      {
        key: 'item:1:materialCode',
        itemNo: 1,
        label: '재질',
        value: '스탠다드 화이트',
      },
      { key: 'item:1:quantity', itemNo: 1, label: '수량', value: '5개' },
    ]);
  });
});

describe('recommendedFields', () => {
  it('AI가 채운 값이 그대로인 칸만 고르고, 고객이 고친 칸은 뺀다', () => {
    const filled = {
      ...applyOptionsPatch(draftQuote(), 1, change.items[0].patch),
      requestedDueDate: FUTURE_DATE,
    };
    expect([...recommendedFields(change, filled, 1)].sort()).toEqual([
      'materialCode',
      'quantity',
      'requestedDueDate',
    ]);

    const edited = applyOptionsPatch(filled, 1, { quantity: 7 });
    expect([...recommendedFields(change, edited, 1)].sort()).toEqual([
      'materialCode',
      'requestedDueDate',
    ]);
    // 다른 파일에는 희망 수령일만 (견적 전체 칸)
    expect([...recommendedFields(change, filled, 2)]).toEqual([
      'requestedDueDate',
    ]);
    expect(recommendedFields(null, filled, 1).size).toBe(0);
  });
});

describe('editedSince', () => {
  it('그사이 값이 바뀐 품목 칸과 희망 수령일만 고른다', () => {
    const before = draftQuote();
    const after = {
      ...applyOptionsPatch(before, 1, {
        materialCode: 'TOUGH',
        finishCodes: ['PAINTING'],
      }),
      requestedDueDate: FUTURE_DATE,
    };
    expect([...editedSince(before, after)].sort()).toEqual([
      'due',
      'item:1:materialCode',
    ]);
    expect(editedSince(before, before).size).toBe(0);
  });
});

describe('itemConditionsLine', () => {
  it('재질 · 수량 · 후처리 · 수령일(월-일)을 잇고, 빈 칸은 고를 것을 알린다', () => {
    const [first, second] = draftQuote().items;
    expect(itemConditionsLine(first, catalog, FUTURE_DATE)).toBe(
      '스탠다드 그레이 · 2개 · 도색 · 11-06',
    );
    expect(itemConditionsLine(second, catalog, null)).toBe(
      '재질 선택 필요 · 수량 선택 필요 · 기본 후처리',
    );
  });
});

describe('pastReply', () => {
  const ask: Ask = {
    key: 'missing:2:materialCode',
    itemNo: 2,
    message: '재질을 골라주세요',
    choices: [],
    answer: null,
  };
  const base = {
    error: null,
    notice: null,
    applied: null,
    asks: [],
    catalog,
    quote: draftQuote(),
    result: interpretResult(),
  };

  it('오류가 있으면 오류 문구를, 결과가 없으면 남기지 않는다', () => {
    expect(pastReply({ ...base, error: '실패했어요' })).toEqual({
      title: '실패했어요',
      rows: [],
      lines: [],
    });
    expect(pastReply({ ...base, result: null })).toBeNull();
  });

  it('안내 · 채운 조건 · 되물음 순서로 제목을 고르고, 채운 줄과 물음을 남긴다', () => {
    expect(
      pastReply({ ...base, notice: '해석하는 동안 조건이 바뀌었어요.' })?.title,
    ).toBe('해석하는 동안 조건이 바뀌었어요.');
    const filled = pastReply({ ...base, applied: change, asks: [ask] });
    expect(filled?.title).toBe(FILLED_TITLE);
    expect(filled?.rows).toHaveLength(3);
    expect(filled?.lines).toEqual([
      { key: 'missing:2:materialCode', text: 'lid.stl · 재질을 골라주세요' },
    ]);
    expect(pastReply({ ...base, asks: [ask] })?.title).toBe(ASKS_TITLE);
  });

  it('채울 것이 없으면 찾지 못했는지 · 지금과 같은지 나누고, 되살린 결과는 남기지 않는다', () => {
    expect(pastReply(base)?.title).toBe(NOT_FOUND_TITLE);
    const same = interpretResult({
      items: [{ itemNo: 1, fields: { quantity: 2 }, evidence: {} }],
    });
    expect(nothingToFill(same)).toBe(false);
    expect(pastReply({ ...base, result: same })?.title).toBe(SAME_TITLE);
    expect(pastReply({ ...base, restored: true })).toBeNull();
  });

  it('되돌렸거나 저장이 실패해 채우지 않은 제안은 AI 제안으로 남긴다 (지금과 같다고 쓰지 않는다)', () => {
    const offered = pastReply({
      ...base,
      result: interpretResult({
        items: [{ itemNo: 1, fields: { quantity: 10 }, evidence: {} }],
      }),
      suggestions: [
        {
          key: 'item:1:quantity',
          itemNo: 1,
          field: 'quantity',
          value: 10,
          usable: true,
        },
      ],
    });
    expect(offered?.title).toBe(SUGGESTION_TITLE);
    expect(offered?.rows).toEqual([
      expect.objectContaining({ itemNo: 1, label: '수량', value: '10개' }),
    ]);
  });
});
