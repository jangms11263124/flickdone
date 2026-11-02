import { describe, expect, it } from 'vitest';
import type { Material } from '../api/catalog-api';
import type { DraftQuote } from '../api/quotes-api';
import {
  applyOptionsPatch,
  fitToMaterial,
  patchForMaterial,
} from './item-options';

const clear: Material = {
  code: 'CLEAR',
  name: '투명',
  minWallMm: 0.6,
  layerHeightsMm: [0.1, 0.05],
  finishes: ['CLEAR_COAT'],
};
const tough: Material = { ...clear, code: 'TOUGH', layerHeightsMm: [0.1] };

const quote: DraftQuote = {
  quoteNo: 'Q-1',
  status: 'DRAFT',
  requestText: null,
  customerNote: null,
  requestedDueDate: null,
  needsReview: false,
  baseVersion: 'v1',
  items: [1, 2].map((itemNo) => ({
    itemNo,
    file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
    options: {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: ['SANDING'],
      layerHeightMm: 0.05,
    },
  })),
  interpretation: null,
};

describe('patchForMaterial', () => {
  it('새 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다', () => {
    const options = {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: ['SANDING', 'CLEAR_COAT'],
      layerHeightMm: 0.05,
    };

    expect(patchForMaterial(clear, options)).toEqual({
      materialCode: 'CLEAR',
      finishCodes: ['CLEAR_COAT'],
      layerHeightMm: 0.05,
    });
    expect(patchForMaterial(tough, options).layerHeightMm).toBeNull();
  });
});

describe('fitToMaterial', () => {
  const options = quote.items[0].options; // 스탠다드 그레이 · 연마 · 0.05mm

  it('수정 뒤 재질에 맞춰 못 쓰는 후처리 · 적층 두께를 빼고, 보내지 않던 칸은 빠질 때만 넣는다', () => {
    expect(fitToMaterial({ quantity: 3 }, options, [clear])).toEqual({
      quantity: 3,
    });
    expect(
      fitToMaterial({ materialCode: 'CLEAR' }, options, [clear, tough]),
    ).toEqual({ materialCode: 'CLEAR', finishCodes: [] });
    expect(
      fitToMaterial(
        { materialCode: 'TOUGH', finishCodes: ['CLEAR_COAT'] },
        options,
        [clear, tough],
      ),
    ).toEqual({
      materialCode: 'TOUGH',
      finishCodes: ['CLEAR_COAT'],
      layerHeightMm: null,
    });
  });

  it('재질을 모르면 그대로 둔다', () => {
    expect(fitToMaterial({ finishCodes: ['X'] }, options, [])).toEqual({
      finishCodes: ['X'],
    });
  });
});

describe('applyOptionsPatch', () => {
  it('보낸 칸만 그 품목에서 바꾼다', () => {
    const next = applyOptionsPatch(quote, 2, { quantity: 9 });

    expect(next.items[1]?.options).toEqual({
      materialCode: 'STD_GREY',
      quantity: 9,
      finishCodes: ['SANDING'],
      layerHeightMm: 0.05,
    });
    expect(next.items[0]).toBe(quote.items[0]);
  });

  it('null은 값을 비운다', () => {
    const next = applyOptionsPatch(quote, 1, { layerHeightMm: null });
    expect(next.items[0]?.options.layerHeightMm).toBeNull();
  });
});
