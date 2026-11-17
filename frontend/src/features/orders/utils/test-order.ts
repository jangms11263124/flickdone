import type {
  OrderDetail,
  OrderItem,
  OrderPayment,
} from '../api/order-detail-api';

/** 테스트용 주문 품목. 재질 ABS_LIKE · 후공정 샌딩(+기본 서포트 제거) · X축 세움 */
export function orderItem(patch: Partial<OrderItem> = {}): OrderItem {
  return {
    itemNo: 'ORD-261020-0003-01',
    materialCode: 'ABS_LIKE',
    quantity: 10,
    layerHeightMm: 0.1,
    finishCodes: ['SANDING', 'SUPPORT_REMOVAL'],
    orientation: 'X_UP',
    requestedDueDate: '2026-11-10',
    remakeCount: 0,
    acknowledgedWarnRules: [],
    externalRef: null,
    fileId: 'fil_1',
    fileName: 'bracket_v3.stl',
    unitPrice: 100_000,
    quantityDiscountRate: 1,
    lineFixedCost: 0,
    lineTotal: 1_000_000,
    currency: 'KRW',
    ...patch,
  };
}

/** 테스트용 고객 주문 상세. 제작 중 · 결제 완료 · 재제작 없음 */
export function orderDetail(patch: Partial<OrderDetail> = {}): OrderDetail {
  return {
    orderNo: 'ORD-261020-0003',
    status: 'PRINTING',
    remakeCount: 0,
    requestedDueDate: '2026-11-12',
    itemsCount: 2,
    createdAt: '2026-10-20T01:00:00Z',
    statusOccurredAt: '2026-10-21T01:00:00Z',
    productionStartedAt: '2026-10-21T00:00:00Z',
    printingStartedAt: '2026-10-21T01:00:00Z',
    updatedAt: '2026-10-21T01:00:00Z',
    unit: 'MM',
    paymentStatus: 'PAID',
    paymentDueDate: '2026-10-23',
    paymentOverdue: false,
    chargeAmount: 1_821_160,
    currency: 'KRW',
    quote: { quoteNo: 'Q-261020-0007', revisionNo: 1 },
    itemsTotal: 1_655_621,
    total: 1_655_600,
    vat: 165_560,
    vatRate: 0.1,
    leadTimeBusinessDays: 6,
    expectedDueDate: null,
    reviewFlags: [],
    dfmWarnAcknowledgedAt: null,
    shipping: null,
    consents: { shippingPrivacyAgreedAt: null, statusNotifications: true },
    remakeCharge: {
      totalKrw: 0,
      vatKrw: 0,
      paidKrw: 0,
      pending: false,
      dueDate: null,
    },
    items: [
      orderItem(),
      orderItem({
        itemNo: 'ORD-261020-0003-02',
        fileName: 'cover_plate.stl',
        quantity: 2,
        finishCodes: ['SUPPORT_REMOVAL'],
        orientation: 'ORIGINAL',
        requestedDueDate: null,
        lineTotal: 655_600,
      }),
    ],
    ...patch,
  };
}

export function orderPayment(patch: Partial<OrderPayment> = {}): OrderPayment {
  return {
    kind: 'PAYMENT',
    purpose: 'ORDER',
    status: 'SUCCEEDED',
    method: '계좌이체',
    amountKrw: 1_821_160,
    currency: 'KRW',
    occurredAt: '2026-10-21T02:10:00Z',
    createdAt: '2026-10-21T02:12:30Z',
    ...patch,
  };
}

/** GET /materials · /finishes 응답 (이름 변환에 쓰는 칸만) */
export const CATALOG = {
  materials: {
    items: [{ code: 'ABS_LIKE', name: 'ABS 유사 레진' }],
  },
  finishes: {
    items: [
      { code: 'SANDING', name: '샌딩', required: false },
      { code: 'SUPPORT_REMOVAL', name: '서포트 제거', required: true },
    ],
  },
};
