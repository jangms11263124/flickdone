import type {
  DfmCheck,
  QuoteSheet,
  QuoteSheetItem,
} from '../api/quote-sheet-api';

/** 테스트용 견적서 품목. 경고(checks)만 바꿔 쓴다 (docs/api.md 5장 샘플 P02) */
export function sheetItem(
  itemNo: number,
  checks: DfmCheck[] = [],
): QuoteSheetItem {
  return {
    itemNo,
    file: { fileId: `fil_${itemNo}`, name: `part-${itemNo}.stl` },
    analysis: { status: 'SUCCEEDED' },
    calcStatus: 'COMPUTED',
    pricingSource: 'ENGINE',
    options: {
      materialCode: 'STD_GREY',
      quantity: 10,
      finishCodes: [],
      layerHeightMm: 0.1,
      orientation: 'ORIGINAL',
    },
    price: {
      unitPrice: 1115,
      quantityDiscountRate: 0.95,
      lineFixedCost: 2000,
      lineTotal: 12593,
    },
    leadTimeBusinessDays: 6,
    dfm: {
      verdict: checks.some((c) => c.verdict === 'WARN') ? 'WARN' : 'PASS',
      checks,
    },
  };
}

export function dfmCheck(overrides: Partial<DfmCheck>): DfmCheck {
  return {
    ruleCode: 'OVERHANG',
    verdict: 'WARN',
    ackRequired: false,
    measured: null,
    threshold: null,
    explanation: '',
    explanationSource: 'DEFAULT',
    ...overrides,
  };
}

/** 주문할 수 있는 견적서 (QUOTED · 유효기간 넉넉함 · 최소 금액 충족) */
export function quoteSheetFixture(
  overrides: Partial<QuoteSheet> = {},
): QuoteSheet {
  return {
    quoteNo: 'Q-1',
    status: 'QUOTED',
    currency: 'KRW',
    requestText: null,
    customerNote: null,
    // 희망 수령일은 내일 이후만 고를 수 있어(condition-fields.tsx) 오늘이 지나도 걸리지 않게 먼 날로 둔다.
    // 2026-11-20과 같은 금요일이라 화면에는 그대로 '11월 20일 (금)'
    requestedDueDate: '2099-11-20',
    expiresAt: '2099-01-01T00:00:00Z',
    revisionNo: 2,
    items: [sheetItem(1)],
    summary: {
      itemsTotal: 25186,
      total: 25200,
      vat: 2520,
      totalWithVat: 27720,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: 6,
      expectedDueDate: '2026-11-06',
      partial: false,
    },
    review: null,
    rejection: null,
    timeline: {
      receivedAt: '2026-10-20T01:00:00Z',
      interpretedAt: null,
      dfmCheckedAt: '2026-10-20T01:05:00Z',
      reviewRequestedAt: null,
      repliedAt: null,
    },
    ...overrides,
  };
}
