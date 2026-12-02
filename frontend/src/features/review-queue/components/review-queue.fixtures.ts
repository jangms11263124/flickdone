import type { ReviewTaskDetail } from '../types';

type Item = ReviewTaskDetail['items'][number];

/** 가격·원가·DFM·RAG가 모두 있는 품목 (엔진 계산) */
export const pricedItem = (patch: Partial<Item> = {}): Item => ({
  itemNo: 1,
  file: {
    fileId: 'file-1',
    name: 'bracket.stl',
    unit: 'MM',
    status: 'UPLOADED',
    deleted: false,
  },
  analysis: { status: 'SUCCEEDED', failureReason: null, error: null },
  calcStatus: 'COMPUTED',
  pricingSource: 'ENGINE',
  options: {
    materialCode: 'ABS_LIKE',
    layerHeightMm: 0.05,
    quantity: 10,
    finishCodes: ['SANDING', 'PAINT'],
    orientation: 'X_UP',
  },
  requestedMaterialText: null,
  requestedFinishText: '무광 도장',
  price: {
    unitPrice: 13_268,
    quantityDiscountRate: 0.95,
    lineFixedCost: 2_000,
    lineTotal: 254_092,
    materialCost: 5_318,
    machineCost: 819,
    finishCost: 3_691,
    ragTimeFactor: 1.2048,
    ragMaterialFactor: 1.2836,
    cost: 9_828,
    marginRate: 0.35,
    margin: 3_440,
  },
  leadTimeBusinessDays: 6,
  dfm: {
    verdict: 'WARN',
    checks: [
      {
        ruleCode: 'OVERHANG',
        verdict: 'WARN',
        measured: 0.411,
        threshold: 0.3,
        explanation:
          '아래로 기울어진 면이 많아(41%) 서포트 자국이 남을 수 있어요.',
        explanationSource: 'DEFAULT',
      },
      {
        ruleCode: 'MIN_WALL',
        verdict: 'PASS',
        measured: 1.2,
        threshold: 0.8,
        explanation: null,
        explanationSource: 'DEFAULT',
      },
    ],
  },
  ragMatches: [
    {
      historyNo: 'H-2026-0001',
      rank: 1,
      similarity: 0.91234,
      timeRatio: 1.2423,
      materialRatio: 1.3036,
      excluded: false,
    },
    {
      historyNo: 'H-2026-0002',
      rank: 2,
      similarity: 0.5,
      timeRatio: 3.1,
      materialRatio: 2.9,
      excluded: true,
    },
  ],
  wallExcludedObservation: null,
  meshErrors: null,
  ...patch,
});

/** 계산하지 못해 가격이 없고 분석이 실패한 품목 */
export const unpricedItem = (patch: Partial<Item> = {}): Item =>
  pricedItem({
    itemNo: 2,
    file: {
      fileId: 'file-2',
      name: 'broken.stl',
      unit: 'INCH',
      status: 'UPLOADED',
      deleted: false,
    },
    analysis: {
      status: 'FAILED',
      failureReason: 'PARSE_ERROR',
      error: '메시를 해석하지 못했습니다. <b>x</b>',
    },
    calcStatus: 'NOT_COMPUTED',
    pricingSource: null,
    options: {
      materialCode: null,
      layerHeightMm: null,
      quantity: null,
      finishCodes: [],
      orientation: null,
    },
    requestedMaterialText: '내열 소재',
    requestedFinishText: null,
    price: null,
    leadTimeBusinessDays: null,
    dfm: { verdict: null, checks: [] },
    ragMatches: [],
    ...patch,
  });

/** 수동 단가(원가 항목 없음)이고 원본이 삭제된 품목 */
export const manualDeletedItem = (patch: Partial<Item> = {}): Item =>
  pricedItem({
    itemNo: 3,
    file: {
      fileId: 'file-3',
      name: null,
      unit: 'MM',
      status: 'UPLOADED',
      deleted: true,
    },
    pricingSource: 'MANUAL',
    price: {
      unitPrice: 50_000,
      quantityDiscountRate: 1,
      lineFixedCost: 0,
      lineTotal: 500_000,
      materialCost: null,
      machineCost: null,
      finishCost: null,
      ragTimeFactor: null,
      ragMaterialFactor: null,
      cost: null,
      marginRate: null,
      margin: null,
    },
    dfm: { verdict: 'PASS', checks: [] },
    ragMatches: [],
    ...patch,
  });

export const richDetail = (
  patch: Partial<ReviewTaskDetail> = {},
): ReviewTaskDetail => ({
  taskId: 'rich',
  status: 'OPEN',
  reasons: [
    { code: 'HIGH_AMOUNT', detail: '공급가가 기준 금액 이상입니다.' },
    { code: 'ANALYSIS_FAILED', itemNo: 2 },
  ],
  expectedReplyAt: '2026-11-03T09:00:00Z',
  createdAt: '2026-11-02T00:00:00Z',
  resolvedAt: null,
  resolutionNote: null,
  rejectionReason: null,
  quote: {
    quoteNo: 'Q-20261102-RICH',
    status: 'IN_REVIEW',
    customer: { userId: 'user-1', name: '홍길동', email: 'hong@example.com' },
    requestText:
      '조립용 브래킷입니다.\n도장 색상은 무광 회색으로 부탁드립니다.',
    customerNote: '납기 우선입니다.',
    specFile: null,
    needsReview: true,
  },
  revision: {
    revisionNo: 1,
    createdByType: 'CUSTOMER',
    requestedDueDate: '2026-11-10',
  },
  items: [pricedItem(), unpricedItem(), manualDeletedItem()],
  summary: {
    itemsTotal: 754_092,
    total: 754_092,
    vat: 75_409,
    totalWithVat: 829_501,
    leadTimeBusinessDays: 6,
    dfmVerdict: 'WARN',
  },
  aiCalls: [
    {
      kind: 'INTERPRET',
      round: 1,
      attemptNo: 2,
      model: 'qwen-plus',
      promptVersion: 'interpret-v3',
      schemaValid: true,
      latencyMs: 1830,
      error: null,
      result: {
        materialCode: 'ABS_LIKE',
        note: '<img src=x onerror=alert(1)>',
      },
      createdAt: '2026-11-02T00:01:00Z',
    },
    {
      kind: 'DFM_EXPLAIN',
      round: null,
      attemptNo: null,
      model: null,
      promptVersion: null,
      schemaValid: false,
      latencyMs: null,
      error: '응답 형식이 맞지 않습니다.',
      result: null,
      createdAt: '2026-11-02T00:02:00Z',
    },
  ],
  ...patch,
});
