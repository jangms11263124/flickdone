import { describe, expect, it } from 'vitest';
import type { Material } from '../api/catalog-api';
import type { DraftQuote } from '../api/quotes-api';
import {
  applyOptionsPatch,
  fitToMaterial,
  patchForMaterial,
  materialLabel,
  sameOptions,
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
    draftOptions: null,
    options: {
      materialCode: 'STD_GREY',
      quantity: 5,
      finishCodes: ['SANDING'],
      layerHeightMm: 0.05,
    },
  })),
  specFile: null,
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

describe('sameOptions', () => {
  const options = {
    materialCode: 'STD_GREY',
    quantity: 5,
    finishCodes: ['SANDING', 'PAINTING'],
    layerHeightMm: null,
  };

  it('후처리는 고른 순서를 따지지 않고, 칸 하나라도 다르면 다르다', () => {
    expect(
      sameOptions(options, {
        ...options,
        finishCodes: ['PAINTING', 'SANDING'],
      }),
    ).toBe(true);
    expect(sameOptions(options, { ...options, quantity: 6 })).toBe(false);
    expect(sameOptions(options, { ...options, finishCodes: ['SANDING'] })).toBe(
      false,
    );
    expect(sameOptions(options, { ...options, layerHeightMm: 0.05 })).toBe(
      false,
    );
  });
});

describe('materialLabel', () => {
  it('괄호 속 영문은 아래 줄로 나누고, 괄호가 없으면 그대로 둔다', () => {
    expect(materialLabel('연질(Flexible 80A)')).toEqual({
      main: '연질',
      sub: 'Flexible 80A',
    });
    expect(materialLabel('내마모·연성 (Durable)')).toEqual({
      main: '내마모·연성',
      sub: 'Durable',
    });
    expect(materialLabel('스탠다드 그레이')).toEqual({
      main: '스탠다드 그레이',
      sub: null,
    });
    for (const name of [
      '(Tough)',
      '고강도()',
      'A(B(C))',
      '고강도(Tough) 레진',
    ]) {
      expect(materialLabel(name)).toEqual({ main: name, sub: null });
    }
  });
});
