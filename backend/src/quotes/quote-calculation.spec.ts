import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { unresolvedMaterialCases } from '../../test/support/quote-review-cases';
import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import { evaluateDfm } from '../dfm/evaluate-dfm';
import { calculateLine } from '../pricing/pricing-engine';
import {
  applyManualPrices,
  calculateQuoteResult,
  customerPrice,
  type CalculationItem,
} from './quote-calculation';

function unresolvedItem(
  unknownMaterial: boolean,
  complete: boolean,
): CalculationItem {
  const now = new Date('2026-10-27T00:00:00Z');
  return {
    item: {
      id: 'item-1',
      quoteId: 'quote-1',
      itemNo: 1,
      fileId: 'file-1',
      materialCode: null,
      quantity: 50,
      finishCodes: [],
      layerHeightMm: null,
      requestedMaterialText: unknownMaterial ? '마스터에 없는 재질' : null,
      requestedFinishText: null,
      draftOptions: null,
      addedAt: now,
      removedAt: null,
    },
    file: {
      id: 'file-1',
      publicId: 'fil_fixture',
      ownerId: 'customer-1',
      guestSessionId: null,
      kind: 'MODEL',
      format: 'STL',
      originalName: 'fixture.stl',
      uploadKey: 'fixture/upload',
      storageKey: 'fixture/model',
      sizeBytes: 100,
      sha256: null,
      unit: 'MM',
      status: 'UPLOADED',
      rejectReason: null,
      currentAnalysisJobId: null,
      createdAt: now,
      deletedAt: null,
      purgedAt: null,
    },
    analysis: null,
    dfm: null,
    analysisComplete: complete,
    analysisStatus: 'SUCCEEDED',
    rag: { available: false, embeddingVersion: null, matches: [] },
  };
}

describe('견적 검토 사유에서 분석 완료와 재질 확정을 구분한다', () => {
  it.each(unresolvedMaterialCases)(
    '미등록 재질=$unknown, 분석 완료=$complete의 사유 목록을 정확히 보존한다',
    ({ unknown, complete, reasons }) => {
      const result = calculateQuoteResult(
        samplePricingPolicy,
        '2026-10-27',
        null,
        [unresolvedItem(unknown, complete)],
        !unknown,
        [],
      );
      expect(result.reasons).toEqual(reasons);
      expect(result.items[0]?.response).toMatchObject({
        calcStatus: 'NOT_COMPUTED',
        price: null,
        dfm: { verdict: null, checks: [] },
      });
      expect(result.summary.partial).toBe(true);
    },
  );
});

describe('측정을 끝까지 못 한 복잡한 모델 (COMPLEX_MODEL)', () => {
  it('재질이 미확정이라 DFM을 숨겨도 ANALYSIS_FAILED 대신 COMPLEX_MODEL 하나로 보낸다', () => {
    const result = calculateQuoteResult(
      samplePricingPolicy,
      '2026-10-27',
      null,
      [{ ...unresolvedItem(false, false), complexModel: true }],
      false,
      [],
      true, // 미리보기: 재질 미확정도 400 없이 사유만 본다
    );
    expect(result.reasons).toEqual([{ code: 'COMPLEX_MODEL', itemNo: 1 }]);
  });

  it('분석이 끝났어도 복잡한 모델이면 검토 사유를 더한다', () => {
    const result = calculateQuoteResult(
      samplePricingPolicy,
      '2026-10-27',
      null,
      [{ ...unresolvedItem(false, true), complexModel: true }],
      false,
      [],
      true, // 미리보기: 재질 미확정도 400 없이 사유만 본다
    );
    expect(result.reasons).toEqual([{ code: 'COMPLEX_MODEL', itemNo: 1 }]);
  });
});

describe('말로 만들기 시연 결과 파일', () => {
  const demo = (entry: CalculationItem): CalculationItem => ({
    ...entry,
    file: {
      ...entry.file,
      uploadKey: 'master-mode-result:model-jobs/mjb_1/attempt/result.stl',
    },
  });
  const modelReasons = (complete: boolean): CalculationItem => ({
    ...unresolvedItem(false, complete),
    complexModel: true,
    dfm: {
      verdict: 'FAIL',
      complete,
      autoQuoteAllowed: false,
      checks: [],
      warnRuleCodes: [],
      reviewReasons: ['DFM_FAIL', 'COMPLEX_MODEL'],
    } as unknown as CalculationItem['dfm'],
  });
  const reasonsOf = (entry: CalculationItem, extra: { code: string }[] = []) =>
    calculateQuoteResult(
      samplePricingPolicy,
      '2026-10-27',
      null,
      [entry],
      false,
      extra,
      true,
    ).reasons;

  it('분석을 끝까지 마쳤으면 모델 사유(DFM 불가 · 복잡한 모델)를 운영자 확인으로 보내지 않는다', () => {
    expect(reasonsOf(modelReasons(true)).map((r) => r.code)).toEqual([
      'DFM_FAIL',
      'COMPLEX_MODEL',
    ]);
    expect(reasonsOf(demo(modelReasons(true)))).toEqual([]);
  });

  it('분석이 실패 · 미완료면 시연 파일도 평소처럼 운영자 확인으로 보낸다(가격 없는 견적 완료 방지)', () => {
    expect(reasonsOf(demo(modelReasons(false))).map((r) => r.code)).toEqual([
      'DFM_FAIL',
      'COMPLEX_MODEL',
    ]);
    expect(reasonsOf(demo(unresolvedItem(false, false)))).toEqual([
      { code: 'ANALYSIS_FAILED', itemNo: 1 },
    ]);
  });

  it('고객 선택 사유는 그대로 남긴다', () => {
    expect(
      reasonsOf(demo({ ...unresolvedItem(true, true) }), [
        { code: 'HIGH_AMOUNT' },
      ]),
    ).toEqual([
      { code: 'HIGH_AMOUNT' },
      { code: 'UNKNOWN_MATERIAL_OR_FINISH', itemNo: 1 },
    ]);
  });
});

describe('운영자 수동 단가 (ERD 4.15 MANUAL)', () => {
  const policy = samplePricingPolicy;
  const date = '2026-10-27';
  const withMaterial = (itemNo: number, complete: boolean): CalculationItem => {
    const base = unresolvedItem(false, complete);
    return {
      ...base,
      item: {
        ...base.item,
        itemNo,
        materialCode: 'STD_GREY',
        finishCodes: ['SANDING'],
      },
    };
  };

  it('계산하지 못한 품목: 필수 후공정을 넣고 품목당 후공정비를 더한 뒤 합계를 다시 낸다', () => {
    const base = calculateQuoteResult(
      policy,
      date,
      null,
      [withMaterial(1, false)],
      false,
      [],
    );
    expect(base.summary.partial).toBe(true);
    const result = applyManualPrices(policy, date, base, [
      {
        itemNo: 1,
        unitPrice: 1235,
        leadTimeBusinessDays: 7,
        orientation: 'X_UP',
      },
    ]);
    expect(result.items[0]?.response).toMatchObject({
      calcStatus: 'NOT_COMPUTED',
      pricingSource: 'MANUAL',
      // 엔진과 같은 순서: 개당(표면적) 후공정 → 품목당 후공정 (BASIC 2,000원)
      options: {
        finishCodes: ['SUPPORT_REMOVAL', 'SANDING', 'BASIC'],
        layerHeightMm: 0.1,
        orientation: 'X_UP',
      },
      price: {
        unitPrice: 1235,
        quantityDiscountRate: 1,
        lineFixedCost: 2000,
        lineTotal: 1235 * 50 + 2000,
      },
      leadTimeBusinessDays: 7,
    });
    // 63,750원 → 100원 반올림 63,800원, 부가세 6,380원
    expect(result.summary).toMatchObject({
      itemsTotal: 63750,
      total: 63800,
      vat: 6380,
      totalWithVat: 70180,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: 7,
      partial: false,
    });
    expect(result.summary.expectedDueDate).not.toBeNull();
  });

  it('계산한 품목: 엔진의 방향·납기·품목당 후공정비는 그대로, 단가만 덮고 엔진 값은 line에 남긴다', () => {
    const lineOf = (itemNo: number) =>
      calculateLine(policy, date, {
        itemNo,
        geometry: {
          bboxXMm: 40,
          bboxYMm: 20,
          bboxZMm: 30,
          volumeMm3: 1000,
          surfaceAreaMm2: 600,
          overhangRatio: 0.1,
        },
        materialCode: 'STD_GREY',
        quantity: 50,
        finishCodes: ['SANDING'],
        dfmVerdict: 'PASS',
        ragMatches: [],
      });
    const items = [1, 2].map((itemNo) => {
      const entry = withMaterial(itemNo, true);
      const line = lineOf(itemNo);
      return {
        ...entry,
        line,
        response: {
          itemNo,
          file: { fileId: entry.file.publicId, name: entry.file.originalName },
          analysis: { status: 'SUCCEEDED' as const },
          calcStatus: 'COMPUTED' as const,
          pricingSource: 'ENGINE' as const,
          options: {
            materialCode: 'STD_GREY',
            quantity: 50,
            finishCodes: ['SUPPORT_REMOVAL', 'SANDING', 'BASIC'],
            layerHeightMm: line.layerHeightMm,
            orientation: line.orientation,
          },
          price: customerPrice(line),
          leadTimeBusinessDays: line.leadTimeBusinessDays,
          dfm: { verdict: null, checks: [] },
        },
      };
    });
    const engine = items[1]!;
    const result = applyManualPrices(
      policy,
      date,
      {
        items,
        summary: calculateQuoteResult(policy, date, null, [], false, [])
          .summary,
        reasons: [],
        embeddingVersion: null,
      },
      [{ itemNo: 1, unitPrice: 5000 }],
    );
    const [manual, untouched] = result.items;
    const line = lineOf(1);
    expect(manual?.line).toEqual(line);
    expect(manual?.response).toMatchObject({
      calcStatus: 'COMPUTED',
      pricingSource: 'MANUAL',
      options: { orientation: line.orientation },
      price: {
        unitPrice: 5000,
        quantityDiscountRate: 1,
        lineFixedCost: line.lineFixedCost,
        lineTotal: 5000 * 50 + line.lineFixedCost,
      },
      leadTimeBusinessDays: line.leadTimeBusinessDays,
    });
    expect(untouched).toBe(engine);
    const itemsTotal = 5000 * 50 + line.lineFixedCost + line.lineTotal;
    expect(result.summary).toMatchObject({
      itemsTotal,
      total: Math.round(itemsTotal / 100) * 100,
      partial: false,
    });
  });
});

describe('금액을 내는 품목과 사유 순서 (특성 시험)', () => {
  const pricedEntry = (
    itemNo: number,
    analysis = dfmAnalysis(),
    patch: Partial<CalculationItem> = {},
  ): CalculationItem => {
    const base = unresolvedItem(false, true);
    return {
      ...base,
      item: {
        ...base.item,
        id: `item-${itemNo}`,
        itemNo,
        materialCode: 'STD_GREY',
        finishCodes: ['SANDING'],
      },
      file: { ...base.file, id: `file-${itemNo}`, publicId: `fil_${itemNo}` },
      dfm: {
        ...evaluateDfm(samplePricingPolicy, { ...dfmInput(analysis), itemNo }),
        context: {
          fileId: `file-${itemNo}`,
          quoteItemId: `item-${itemNo}`,
          quoteRevisionId: null,
        },
      },
      ...patch,
    };
  };
  const price = {
    unitPrice: 1488,
    quantityDiscountRate: 0.85,
    lineFixedCost: 2000,
    lineTotal: 65240,
  };

  it('제작 검사 실패 · 측정 미완료 · 복잡한 모델 · 수량 없음 · 시연 파일을 섞어도 사유와 금액이 그대로다', () => {
    const base = pricedEntry(5);
    const entries: CalculationItem[] = [
      pricedEntry(1, dfmAnalysis(), {
        rag: { available: true, embeddingVersion: 'emb-v1', matches: [] },
      }),
      pricedEntry(2, { ...dfmAnalysis(), wallThicknessP01Mm: 0.2 }),
      pricedEntry(3, { ...dfmAnalysis(), minFeatureMm: null }),
      {
        ...pricedEntry(4, { ...dfmAnalysis(), minFeatureMm: null }),
        complexModel: true,
      },
      { ...base, item: { ...base.item, quantity: null } },
      pricedEntry(
        6,
        { ...dfmAnalysis(), wallThicknessP01Mm: 0.2 },
        {
          file: {
            ...base.file,
            id: 'file-6',
            uploadKey: 'master-mode-result:model-jobs/mjb_1/attempt/result.stl',
          },
        },
      ),
    ];
    const result = calculateQuoteResult(
      samplePricingPolicy,
      '2026-10-27',
      null,
      entries,
      true,
      [{ code: 'HIGH_AMOUNT' }],
    );
    expect(result.reasons).toEqual([
      { code: 'HIGH_AMOUNT' },
      { code: 'DFM_FAIL', itemNo: 2 },
      { code: 'ANALYSIS_FAILED', itemNo: 3 },
      { code: 'COMPLEX_MODEL', itemNo: 4 },
      { code: 'AI_UNRESOLVED' },
    ]);
    expect(
      result.items.map((i) => ({
        itemNo: i.item.itemNo,
        calcStatus: i.response.calcStatus,
        price: i.response.price,
        dfmVerdict: i.line?.dfmVerdict ?? null,
        responseVerdict: i.response.dfm.verdict,
      })),
    ).toEqual([
      {
        itemNo: 1,
        calcStatus: 'COMPUTED',
        price,
        dfmVerdict: 'PASS',
        responseVerdict: 'PASS',
      },
      {
        itemNo: 2,
        calcStatus: 'COMPUTED',
        price,
        dfmVerdict: 'FAIL',
        responseVerdict: 'FAIL',
      },
      {
        itemNo: 3,
        calcStatus: 'COMPUTED',
        price,
        dfmVerdict: 'PASS',
        responseVerdict: null,
      },
      {
        itemNo: 4,
        calcStatus: 'COMPUTED',
        price,
        dfmVerdict: 'PASS',
        responseVerdict: null,
      },
      {
        itemNo: 5,
        calcStatus: 'NOT_COMPUTED',
        price: null,
        dfmVerdict: null,
        responseVerdict: 'PASS',
      },
      {
        itemNo: 6,
        calcStatus: 'COMPUTED',
        price,
        dfmVerdict: 'PASS',
        responseVerdict: 'PASS',
      },
    ]);
    expect(result.summary).toEqual({
      itemsTotal: 326200,
      total: 326200,
      vat: 32620,
      totalWithVat: 358820,
      minimumOrderMet: false,
      shortfallKrw: 0,
      leadTimeBusinessDays: 6,
      expectedDueDate: null,
      partial: true,
    });
    expect(result.embeddingVersion).toBe('emb-v1');
  });
});
