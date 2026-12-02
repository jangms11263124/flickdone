import { ApiError } from '../common/api-error';
import type { AnalysisRow, QuoteItem } from '../quotes/quote-analysis';
import type { CalculationItem } from '../quotes/quote-calculation';
import { adjustedItems, manualPrices } from './review-adjust';

const now = new Date('2026-10-28T00:00:00Z');
const item = (itemNo: number, patch: Partial<QuoteItem> = {}): QuoteItem => ({
  id: `item-${itemNo}`,
  quoteId: 'quote-1',
  itemNo,
  fileId: `file-${itemNo}`,
  materialCode: 'STD_GREY',
  quantity: 50,
  finishCodes: [],
  layerHeightMm: null,
  requestedMaterialText: null,
  requestedFinishText: null,
  draftOptions: null,
  addedAt: now,
  removedAt: null,
  ...patch,
});
const entry = (
  itemNo: number,
  complete: boolean,
  options: {
    unit?: 'MM' | 'INCH';
    analysis?: Partial<AnalysisRow>;
  } = {},
): CalculationItem => ({
  item: item(itemNo),
  file: {
    id: `file-${itemNo}`,
    publicId: `fil_${itemNo}`,
    ownerId: 'customer-1',
    guestSessionId: null,
    kind: 'MODEL',
    format: 'STL',
    originalName: 'fixture.stl',
    uploadKey: 'fixture/upload',
    storageKey: 'fixture/model',
    sizeBytes: 100,
    sha256: null,
    unit: options.unit ?? 'MM',
    status: 'UPLOADED',
    rejectReason: null,
    currentAnalysisJobId: null,
    createdAt: now,
    deletedAt: null,
    purgedAt: null,
  },
  analysis: (options.analysis as AnalysisRow | undefined) ?? null, // NOSONAR: Partial 값이라 단언을 지우면 tsc 오류(TS2322)
  analysisComplete: complete,
  dfm: null,
  analysisStatus: complete ? 'SUCCEEDED' : 'FAILED',
  rag: { available: false, embeddingVersion: null, matches: [] },
});
const options = { materialCode: 'STD_GREY', quantity: 20, finishCodes: [] };
const manual = {
  options,
  unitPrice: 3000,
  leadTimeBusinessDays: 7,
  orientation: 'X_UP' as const,
};
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError)
      return { status: e.status, code: e.code, details: e.details };
    throw e;
  }
  throw new Error('오류가 나지 않았습니다');
};

describe('운영자 조정 품목 옵션 (ERD 4.15)', () => {
  it('옵션을 준 품목만 바꾸고 요청 원문을 지운다. 레이어 두께는 저장 형식(문자열)으로', () => {
    const [first, second] = adjustedItems(
      [item(1, { requestedFinishText: '금도금' }), item(2, { quantity: 99 })],
      [
        {
          itemNo: 1,
          options: {
            ...options,
            finishCodes: ['SANDING'],
            layerHeightMm: 0.05,
          },
        },
      ],
    );
    expect(first).toMatchObject({
      quantity: 20,
      finishCodes: ['SANDING'],
      layerHeightMm: '0.05',
      requestedFinishText: null,
    });
    expect(second).toEqual(item(2, { quantity: 99 }));
  });

  it.each([
    ['없는 품목 번호', [{ itemNo: 9 }]],
    ['같은 품목 두 번', [{ itemNo: 1 }, { itemNo: 1 }]],
  ])('%s는 400', (_, adjust) => {
    expect(failure(() => adjustedItems([item(1)], adjust))).toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
    });
  });

  it('요청 원문이 남은 품목을 옵션 없이 두면(단가만 줘도) 400 + itemNo', () => {
    const items = [item(1), item(2, { requestedMaterialText: '투명 PC' })];
    for (const adjust of [[], [{ itemNo: 2, unitPrice: 1000 }]])
      expect(failure(() => adjustedItems(items, adjust))).toMatchObject({
        status: 400,
        details: { itemNo: 2 },
      });
  });
});

describe('운영자 조정 수동 단가 (ERD 4.15)', () => {
  it('계산한 품목: 단가를 주면 MANUAL, 안 주면 엔진 가격(목록에 없음)', () => {
    expect(
      manualPrices(
        [entry(1, true), entry(2, true)],
        [{ itemNo: 1, unitPrice: 5000 }],
      ),
    ).toEqual([{ itemNo: 1, unitPrice: 5000 }]);
  });

  it.each([
    ['납기', { leadTimeBusinessDays: 3 }],
    ['출력 방향', { orientation: 'Y_UP' as const }],
  ])('계산한 품목에 %s를 주면 400 (엔진이 정함)', (_, extra) => {
    expect(
      failure(() =>
        manualPrices([entry(1, true)], [{ itemNo: 1, unitPrice: 1, ...extra }]),
      ),
    ).toMatchObject({ status: 400, details: { itemNo: 1 } });
  });

  it('계산하지 못한 품목: 옵션·단가·납기·방향 네 값이 모두 있어야 한다', () => {
    expect(manualPrices([entry(1, false)], [{ itemNo: 1, ...manual }])).toEqual(
      [
        {
          itemNo: 1,
          unitPrice: 3000,
          leadTimeBusinessDays: 7,
          orientation: 'X_UP',
        },
      ],
    );
    const missing = [
      [],
      [{ itemNo: 1, ...manual, options: undefined }],
      [{ itemNo: 1, ...manual, unitPrice: undefined }],
      [{ itemNo: 1, ...manual, leadTimeBusinessDays: undefined }],
      [{ itemNo: 1, ...manual, orientation: undefined }],
    ];
    for (const adjust of missing)
      expect(
        failure(() => manualPrices([entry(1, false)], adjust)),
      ).toMatchObject({ status: 400, details: { itemNo: 1 } });
  });

  it('INCH 파일은 견적에 쓴 결과의 mm 파일이 있어야 한다 (계산 결과, 없으면 최근 성공 결과)', () => {
    const out = { outputStorageKey: 'out/mm.stl' };
    const ok = [
      entry(1, true, { unit: 'INCH', analysis: out }),
      entry(2, false, {
        unit: 'INCH',
        analysis: { ...out, repairStatus: 'FAILED' },
      }),
      // 측정 미완료로 계산하지 못했어도 그 결과의 mm 파일로 출력한다 (ERD 4.10)
      entry(3, false, {
        unit: 'INCH',
        analysis: { ...out, repairStatus: 'SUCCEEDED' },
      }),
    ];
    expect(() =>
      manualPrices(ok, [
        { itemNo: 2, ...manual },
        { itemNo: 3, ...manual },
      ]),
    ).not.toThrow();
    const blocked = [
      [entry(1, true, { unit: 'INCH', analysis: {} }), []],
      [entry(1, false, { unit: 'INCH' }), [{ itemNo: 1, ...manual }]],
      [
        entry(1, false, {
          unit: 'INCH',
          analysis: { repairStatus: 'SUCCEEDED' },
        }),
        [{ itemNo: 1, ...manual }],
      ],
    ] as const;
    for (const [e, adjust] of blocked)
      expect(failure(() => manualPrices([e], adjust))).toMatchObject({
        status: 409,
        code: 'UNIT_CONVERSION_REQUIRED',
        details: { itemNo: 1 },
      });
  });
});
