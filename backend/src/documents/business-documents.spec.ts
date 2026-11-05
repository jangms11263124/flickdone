import type { MemberOrderDetail } from '../orders/order-query.schema';
import type { FinalizedQuote } from '../quotes/quote.schema';
import {
  issuedQuote,
  orderDocument,
  quoteDocument,
  type MasterNames,
} from './business-documents';
import { renderPdf } from './pdf-renderer';

const NOW = new Date('2026-11-05T01:00:00Z');
const names: MasterNames = new Map([
  ['M:STD_GREY', '일반 회색 레진'],
  ['F:SANDING', '샌딩'],
  ['F:PAINT', '도색'],
]);

function quote(patch: Partial<FinalizedQuote> = {}): FinalizedQuote {
  const item = (itemNo: number): FinalizedQuote['items'][number] => ({
    itemNo,
    file: { fileId: `f${itemNo}`, name: `bracket-${itemNo}.stl` },
    analysis: { status: 'SUCCEEDED' },
    calcStatus: 'COMPUTED',
    pricingSource: 'ENGINE',
    options: {
      materialCode: 'STD_GREY',
      quantity: 1200,
      finishCodes: ['SANDING', 'PAINT'],
      layerHeightMm: 0.1,
      orientation: null,
    },
    // 직원 응답처럼 원가·마진이 들어 있어도 문서에는 나오면 안 된다
    price: {
      unitPrice: 12345,
      quantityDiscountRate: 0.07,
      lineFixedCost: 5000,
      lineTotal: 1234567,
      materialCost: 777111,
      machineCost: 777222,
      finishCost: 777333,
      cost: 777444,
      marginRate: 0.35,
      margin: 777555,
    },
    leadTimeBusinessDays: 5,
    dfm: { verdict: 'PASS', checks: [] },
  });
  return {
    quoteNo: 'Q-261105-0001',
    status: 'QUOTED',
    currency: 'KRW',
    requestText: null,
    customerNote: null,
    requestedDueDate: null,
    expiresAt: '2026-11-12T05:30:00Z',
    revisionNo: 2,
    items: [item(1), item(2)],
    summary: {
      itemsTotal: 2469134,
      total: 2469100,
      vat: 246910,
      totalWithVat: 2716010,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: 5,
      expectedDueDate: '2026-11-12',
      partial: false,
    },
    review: null,
    ...patch,
  };
}

function order(patch: Partial<MemberOrderDetail> = {}): MemberOrderDetail {
  return {
    orderNo: 'ORD-261105-0003',
    status: 'RECEIVED',
    remakeCount: 0,
    requestedDueDate: '2026-11-20',
    itemsCount: 1,
    createdAt: '2026-11-04T15:30:00.000Z',
    statusOccurredAt: '2026-11-04T15:30:00.000Z',
    productionStartedAt: null,
    printingStartedAt: null,
    updatedAt: '2026-11-04T15:30:00.000Z',
    unit: 'MM',
    paymentStatus: 'UNPAID',
    chargeAmount: 27500,
    currency: 'KRW',
    quote: { quoteNo: 'Q-261105-0001', revisionNo: 2 },
    itemsTotal: 25012,
    total: 25000,
    vat: 2500,
    vatRate: 0.1,
    leadTimeBusinessDays: 5,
    reviewFlags: [],
    dfmWarnAcknowledgedAt: null,
    remakeCharge: {
      totalKrw: 0,
      vatKrw: 0,
      paidKrw: 0,
      pending: false,
      dueDate: null,
    },
    items: [
      {
        itemNo: 'ORD-261105-0003-01',
        materialCode: 'STD_GREY',
        quantity: 3,
        layerHeightMm: 0.05,
        finishCodes: [],
        orientation: 'ORIGINAL',
        requestedDueDate: null,
        remakeCount: 0,
        acknowledgedWarnRules: [],
        externalRef: null,
        fileName: 'cap.stl',
        unitPrice: 8337,
        quantityDiscountRate: 0,
        lineFixedCost: 0,
        lineTotal: 25012,
        currency: 'KRW',
      },
    ],
    ...patch,
  };
}

describe('194 견적서·주문서 PDF 내용', () => {
  it.each(['QUOTED', 'ACCEPTED', 'EXPIRED'] as const)(
    '가격이 확정된 %s 견적은 견적서를 만든다',
    (status) => {
      expect(issuedQuote(quote({ status })).status).toBe(status);
    },
  );

  it.each([
    ['IN_REVIEW', quote({ status: 'IN_REVIEW' })],
    ['REJECTED', quote({ status: 'REJECTED' })],
    ['DRAFT(확정 전 응답)', { quoteNo: 'Q-1', status: 'DRAFT', items: [] }],
    [
      'QUOTED인데 가격 없는 품목',
      quote({
        items: [{ ...quote().items[0]!, price: null }],
      }),
    ],
  ])('%s는 409 QUOTE_PDF_UNAVAILABLE', async (_, detail) => {
    // 동기 오류를 rejects로 받아 ApiError의 필드까지 본다
    await expect(
      Promise.resolve().then(() => issuedQuote(detail)),
    ).rejects.toMatchObject({
      status: 409,
      code: 'QUOTE_PDF_UNAVAILABLE',
      details: { status: detail.status },
    });
  });

  it('견적서: 품목은 이름·조건·고객 금액만, 합계 4줄 (원가·마진 없음)', () => {
    const doc = quoteDocument(quote(), names, NOW);
    expect(doc.number).toBe('Q-261105-0001 (r2)');
    expect(doc.rows[0]).toEqual([
      '1',
      'bracket-1.stl\n일반 회색 레진 · 레이어 0.1mm\n후공정: 샌딩, 도색',
      '1,200',
      '12,345',
      '7%',
      '5,000',
      '1,234,567',
    ]);
    expect(doc.totals).toEqual([
      ['품목 합계', '2,469,134'],
      ['공급가 (100원 단위 반올림)', '2,469,100'],
      ['부가세', '246,910'],
      ['합계', '2,716,010원'],
    ]);
    expect(doc.meta).toContainEqual(['유효기한', '2026년 11월 12일 오후 2:30']);
    expect(JSON.stringify(doc)).not.toMatch(/777|0\.35|35%/);
  });

  it('견적서: 최소 주문 미달·만료 안내, 모르는 코드는 코드 그대로', () => {
    const doc = quoteDocument(
      quote({
        status: 'EXPIRED',
        summary: {
          ...quote().summary,
          minimumOrderMet: false,
          shortfallKrw: 12800,
        },
      }),
      new Map(),
      NOW,
    );
    expect(doc.meta).toContainEqual(['상태', '만료']);
    expect(doc.notes).toEqual([
      expect.stringContaining('공급가'),
      '최소 주문 금액에 12,800원 모자라 이대로는 주문할 수 없어요.',
      '유효기한이 지난 견적서예요. 주문하려면 견적을 다시 받아 주세요.',
    ]);
    expect(doc.rows[0]![1]).toContain('STD_GREY · 레이어 0.1mm');
    expect(doc.rows[0]![1]).toContain('후공정: SANDING, PAINT');
  });

  it('주문서: 품목 번호는 끝자리, 후공정 없음, 할인 없으면 -, 합계 = 청구 금액', () => {
    const doc = orderDocument(order(), names, NOW);
    expect(doc.number).toBe('ORD-261105-0003');
    expect(doc.rows).toEqual([
      [
        '01',
        'cap.stl\n일반 회색 레진 · 레이어 0.05mm\n후공정: 없음',
        '3',
        '8,337',
        '-',
        '0',
        '25,012',
      ],
    ]);
    expect(doc.meta).toEqual(
      expect.arrayContaining([
        ['상태', '접수'],
        ['결제', '결제 대기'],
        ['주문일', '2026년 11월 5일'],
        ['견적번호', 'Q-261105-0001 (r2)'],
      ]),
    );
    expect(doc.totals.at(-1)).toEqual(['합계', '27,500원']);
  });

  it('주문서: 결제 전 취소는 결제 없음, 재제작 추가 청구는 합계와 따로 표시', () => {
    expect(
      orderDocument(order({ status: 'CANCELLED' }), names, NOW).meta,
    ).toContainEqual(['결제', '결제 없음']);
    const remade = orderDocument(
      order({
        status: 'PRINTING',
        paymentStatus: 'PAID',
        remakeCharge: {
          totalKrw: 10000,
          vatKrw: 1000,
          paidKrw: 0,
          pending: true,
          dueDate: '2026-11-10',
        },
      }),
      names,
      NOW,
    );
    expect(remade.meta).toContainEqual([
      '재제작 추가 청구',
      '11,000원 (부가세 포함, 입금 대기)',
    ]);
    expect(remade.totals.at(-1)).toEqual(['합계', '27,500원']);
  });

  it('PDF: 품목 99개는 여러 쪽, 나눔고딕을 넣는다', async () => {
    const many = quote({
      items: Array.from({ length: 99 }, (_, i) => ({
        ...quote().items[0]!,
        itemNo: i + 1,
        // 긴 파일 이름은 칸 안에서 줄을 바꾼다
        file: {
          fileId: `f${i}`,
          name: `${'아주-긴-파일-이름-'.repeat(6)}${i}.stl`,
        },
      })),
    });
    const pdf = await renderPdf(quoteDocument(many, names, NOW));
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+NanumGothic\b/);
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+NanumGothicBold\b/);
    expect(text.match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(3);
  });
});
