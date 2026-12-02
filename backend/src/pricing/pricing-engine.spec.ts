import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import type { PolicySnapshot } from '../policy/policy.schema';
import {
  calculateLine,
  calculateQuote,
  type LineInput,
  type RagHistory,
} from './pricing-engine';

type RagMatch = {
  historyId: string;
  similarity: number;
  timeRatio: number;
  materialRatio: number;
  excluded: boolean;
};
type LineCase = {
  input: {
    id: string;
    geometry: {
      bboxX: number;
      bboxY: number;
      bboxZ: number;
      volumeCm3: number;
      surfaceAreaCm2: number;
      overhangRatio: number;
    };
    materialCode: string;
    layerHeightMm: number;
    quantity: number;
    finishCodes: string[];
    quoteDate: string;
  };
  expected: { rotatedWarn: boolean; rag: { matches: RagMatch[] } } & Record<
    string,
    unknown
  >;
};
type QuoteCase = {
  id: string;
  requestedDueDate: string | null;
  result: {
    lineIds: string[];
    reviewReasons: { code: string; lineId: string | null }[];
  } & Record<string, unknown>;
};
const fixtures = JSON.parse(
  readFileSync(join(__dirname, '../../../docs/pricing-fixtures.json'), 'utf8'),
) as { lineCases: LineCase[]; quoteCases: QuoteCase[] };

// 픽스처 비율은 소수 4자리로 반올림돼 P03 시간 계수가 1.2049로 어긋남 → 문서 3장 P03 풀이의 이력 원값(분·ml, 비율만 씀)
const P03_HISTORY: Record<string, [number, number, number, number]> = {
  'PH-0374': [22.7, 28.2, 35.51, 46.29],
  'PH-0345': [22.7, 26.2, 11.84, 14.4],
  'PH-0279': [32.2, 38.3, 118.38, 150.3],
  'PH-0183': [22.7, 28, 355.14, 477.62],
};
const history = (m: RagMatch): RagHistory => {
  const [pt, at, pm, am] = P03_HISTORY[m.historyId] ?? [
    1,
    m.timeRatio,
    1,
    m.materialRatio,
  ];
  return {
    historyId: m.historyId,
    similarity: m.similarity,
    predictedPrintSeconds: pt,
    actualPrintSeconds: at,
    predictedMaterialMm3: pm,
    actualMaterialMm3: am,
    defect: m.excluded,
  };
};
const lineCase = (id: string) => {
  const found = fixtures.lineCases.find((c) => c.input.id === id);
  if (!found) throw new Error(id);
  return found;
};
const toInput = ({ input, expected }: LineCase, itemNo = 1): LineInput => ({
  itemNo,
  geometry: {
    bboxXMm: input.geometry.bboxX,
    bboxYMm: input.geometry.bboxY,
    bboxZMm: input.geometry.bboxZ,
    volumeMm3: `${input.geometry.volumeCm3}e3`,
    surfaceAreaMm2: `${input.geometry.surfaceAreaCm2}e2`,
    overhangRatio: input.geometry.overhangRatio,
  },
  materialCode: input.materialCode,
  layerHeightMm: input.layerHeightMm,
  quantity: input.quantity,
  finishCodes: input.finishCodes,
  dfmVerdict: 'PASS',
  ragMatches: expected.rag.matches.map(history),
});
const QUOTE_DATE = '2026-10-20';
const P01 = toInput(lineCase('P01'));
const policyWith = (patch: (p: PolicySnapshot) => void) => {
  const p = structuredClone(samplePricingPolicy);
  patch(p);
  return p;
};
const line = (patch: Partial<LineInput>, policy = samplePricingPolicy) =>
  calculateLine(policy, QUOTE_DATE, { ...P01, ...patch });
const caught = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('예외가 나지 않음');
};

describe('calculateLine — docs/pricing-fixtures.json 품목', () => {
  it.each(fixtures.lineCases.map((c) => [c.input.id, c] as const))(
    '%s',
    (_, c) => {
      const { rotatedWarn, ...expected } = c.expected;
      expect(
        calculateLine(samplePricingPolicy, c.input.quoteDate, toInput(c)),
      ).toMatchObject({
        ...expected,
        buildVolume: rotatedWarn ? 'WARN' : 'PASS',
      });
    },
  );
});

describe('calculateQuote — docs/pricing-fixtures.json 견적서', () => {
  it.each(fixtures.quoteCases.map((c) => [c.id, c] as const))('%s', (_, c) => {
    const { lineIds, reviewReasons, ...expected } = c.result;
    const result = calculateQuote(samplePricingPolicy, {
      quoteDate: QUOTE_DATE,
      requestedDueDate: c.requestedDueDate,
      items: lineIds.map((id, i) => toInput(lineCase(id), i + 1)),
    });
    expect(result).toMatchObject(expected);
    expect(result.reviewReasons).toEqual(
      reviewReasons.map(({ code, lineId }) =>
        lineId ? { code, itemNo: lineIds.indexOf(lineId) + 1 } : { code },
      ),
    );
  });
});

describe('calculateLine — 경계', () => {
  it('어느 방향으로도 안 들어가면 원본 방향으로 계산하고 DFM_FAIL', () => {
    const r = line({
      geometry: { ...P01.geometry, bboxXMm: 250, bboxYMm: 250, bboxZMm: 250 },
    });
    expect(r).toMatchObject({
      orientation: 'ORIGINAL',
      buildVolume: 'FAIL',
      dfmVerdict: 'FAIL',
      perPlate: 1,
      reviewReasons: ['DFM_FAIL'],
    });
  });

  it('DFM 검증을 끄면 장비보다 커도 금액은 내고 DFM_FAIL로 보내지 않는다', () => {
    const r = line({
      geometry: { ...P01.geometry, bboxXMm: 250, bboxYMm: 250, bboxZMm: 250 },
      dfmCheckEnabled: false,
    });
    expect(r).toMatchObject({
      orientation: 'ORIGINAL',
      buildVolume: 'FAIL', // 계산 내역에는 실제 방향 판정을 그대로 남긴다
      dfmVerdict: 'PASS',
      reviewReasons: [],
    });
    expect(r.lineTotal).toBeGreaterThan(0);
  });

  it('분석 쪽 DFM 판정이 FAIL이면 DFM_FAIL, WARN이면 사유 없음', () => {
    expect(line({ dfmVerdict: 'FAIL' }).reviewReasons).toEqual(['DFM_FAIL']);
    expect(line({ dfmVerdict: 'WARN' })).toMatchObject({
      dfmVerdict: 'WARN',
      reviewReasons: [],
    });
  });

  it('레이어 두께를 생략하면 장비 기본값(0.1)', () => {
    const withoutLayer = { ...P01 };
    delete withoutLayer.layerHeightMm;
    expect(
      calculateLine(samplePricingPolicy, QUOTE_DATE, withoutLayer),
    ).toEqual(line({}));
  });

  it('필수 후공정은 고르지 않아도 들어가고, 골라도 한 번만', () => {
    expect(line({ finishCodes: ['BASIC', 'SUPPORT_REMOVAL'] })).toEqual(
      line({}),
    );
  });

  const rag = (
    rows: [
      similarity: number,
      time: number,
      material: number,
      defect?: boolean,
    ][],
  ) =>
    line({
      ragMatches: rows.map(([similarity, time, material, defect], i) => ({
        historyId: `H${i}`,
        similarity,
        predictedPrintSeconds: 1,
        actualPrintSeconds: time,
        predictedMaterialMm3: 1,
        actualMaterialMm3: material,
        defect: defect ?? false,
      })),
    }).rag;

  it('RAG 후보가 모두 불량이면 계수 1.0, 경계 아님', () => {
    expect(rag([[1, 2, 2, true]])).toMatchObject({
      timeFactorRaw: null,
      timeFactor: 1,
      materialFactor: 1,
      boundary: false,
    });
  });

  it('유사도 0 이하인 정상 후보는 목록에 남지만 계수에 안 씀', () => {
    const result = rag([
      [0.5, 1.2, 1.1],
      [-0.3, 3, 3],
      [0, 3, 3],
    ]);
    expect(result).toMatchObject({ timeFactor: 1.2, materialFactor: 1.1 });
    expect(result.matches.map((m) => [m.similarity, m.excluded])).toEqual([
      [0.5, false],
      [-0.3, true],
      [0, true],
    ]);
  });

  it('RAG 후보가 모두 유사도 0 이하면 계수 1.0, 경계 아님', () => {
    expect(
      rag([
        [-0.2, 3, 3],
        [0, 3, 3],
      ]),
    ).toMatchObject({
      timeFactorRaw: null,
      timeFactor: 1,
      materialFactor: 1,
      boundary: false,
    });
  });

  it('RAG 계수 원값이 경계와 같아도 boundary(계산 내역용, 검토 사유 아님)', () => {
    expect(rag([[1, 0.8, 1]])).toMatchObject({
      timeFactor: 0.8,
      boundary: true,
    });
    expect(rag([[1, 1, 1.5]])).toMatchObject({
      materialFactor: 1.5,
      boundary: true,
    });
    expect(rag([[1, 0.8001, 1.4999]]).boundary).toBe(false);
  });

  it('수량 99는 사유 없음, 100은 QUANTITY_LIMIT', () => {
    expect(line({ quantity: 99 }).reviewReasons).toEqual([]);
    expect(line({ quantity: 100 }).reviewReasons).toEqual(['QUANTITY_LIMIT']);
  });

  it('레진이 탱크 용량과 같으면 사유 없음, 넘으면 QUANTITY_LIMIT', () => {
    // P01 개당 레진 1,000 × 1.15 = 1,150mm³ → 2개 2,300mm³
    const tank = (mm3: number) =>
      policyWith((p) => (p.settings.REVIEW.resin_tank_mm3 = mm3));
    expect(line({ quantity: 2 }, tank(2300)).reviewReasons).toEqual([]);
    expect(line({ quantity: 2 }, tank(2299)).reviewReasons).toEqual([
      'QUANTITY_LIMIT',
    ]);
  });

  it.each([
    ['수량 0', { quantity: 0 }, 'VALIDATION_FAILED'],
    ['수량 10,001', { quantity: 10001 }, 'VALIDATION_FAILED'],
    ['수량 소수', { quantity: 1.5 }, 'VALIDATION_FAILED'],
    ['없는 재질', { materialCode: 'GOLD' }, 'VALIDATION_FAILED'],
    ['지원하지 않는 레이어 두께', { layerHeightMm: 0.2 }, 'VALIDATION_FAILED'],
    ['없는 후공정', { finishCodes: ['GILDING'] }, 'VALIDATION_FAILED'],
    [
      '재질이 허용하지 않는 후공정',
      { materialCode: 'HIGH_TEMP', finishCodes: ['PAINTING'] },
      'MATERIAL_FINISH_INCOMPATIBLE',
    ],
  ] as const)('%s → 400 %s', (_, patch, code) => {
    expect(caught(() => line({ ...patch, itemNo: 3 }))).toMatchObject({
      status: 400,
      code,
      details: { itemNo: 3 },
    });
  });

  it('비활성 재질 → 400 VALIDATION_FAILED', () => {
    const policy = policyWith((p) =>
      p.materials.forEach((m) => (m.active = m.code !== 'STD_GREY')),
    );
    expect(caught(() => line({}, policy))).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('calculateQuote — 경계', () => {
  const Q02 = {
    quoteDate: QUOTE_DATE,
    requestedDueDate: null,
    items: ['P02', 'P03', 'P04'].map((id, i) => toInput(lineCase(id), i + 1)),
  }; // 견적 합계 1,655,600, 예상 납기 10-28

  it('견적 합계가 기준과 같으면 HIGH_AMOUNT', () => {
    const limit = (krw: number) =>
      policyWith((p) => (p.settings.REVIEW.quote_total_krw_gte = krw));
    expect(calculateQuote(limit(1655600), Q02).reviewReasonCodes).toEqual([
      'HIGH_AMOUNT',
    ]);
    expect(calculateQuote(limit(1655700), Q02).reviewReasonCodes).toEqual([]);
  });

  it('부가세 포함 합계가 최소 주문 금액과 같으면 주문 가능 (4차 QA 7번)', () => {
    const min = (krw: number) =>
      policyWith((p) => (p.settings.PRICING.minimum_order_krw = krw));
    // Q02 공급가 1,655,600 + 부가세 165,560 = 1,821,160
    expect(calculateQuote(min(1821160), Q02)).toMatchObject({
      minimumOrderMet: true,
      shortfallKrw: 0,
    });
    expect(calculateQuote(min(1821260), Q02)).toMatchObject({
      minimumOrderMet: false,
      shortfallKrw: 100,
    });
  });

  it('희망 납기가 예상 납기와 같으면 사유 없음, 하루 빠르면 DUE_DATE_TOO_SHORT', () => {
    const due = (d: string) =>
      calculateQuote(samplePricingPolicy, { ...Q02, requestedDueDate: d })
        .reviewReasonCodes;
    expect(due('2026-10-28')).toEqual([]);
    expect(due('2026-10-27')).toEqual(['DUE_DATE_TOO_SHORT']);
  });

  it('품목이 없으면 400 VALIDATION_FAILED', () => {
    expect(
      caught(() => calculateQuote(samplePricingPolicy, { ...Q02, items: [] })),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
