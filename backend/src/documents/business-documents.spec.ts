import type { MemberOrderDetail } from '../orders/order-query.schema';
import type { FinalizedQuote } from '../quotes/quote.schema';
import {
  destinationText,
  issuedQuote,
  orderDocument,
  quoteDocument,
  recipientText,
  type MasterNames,
} from './business-documents';
import PDFDocument from 'pdfkit';
import { renderPdf } from './pdf-renderer';
import * as pdfRenderer from './pdf-renderer';
import { QuoteService } from '../quotes/quote.service';
import { OrderQueryService } from '../orders/order-query.service';
import type { Db } from '../db/drizzle.module';
import * as tables from '../db/schema';

const NOW = new Date('2026-11-05T01:00:00Z');
const PARTIES = { supplier: {}, recipient: null };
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
      quantityDiscountRate: 0.95,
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
    rejection: null,
    timeline: {
      receivedAt: '2026-11-05T05:00:00Z',
      interpretedAt: null,
      dfmCheckedAt: '2026-11-05T05:30:00Z',
      reviewRequestedAt: null,
      repliedAt: null,
    },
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
    paymentDueDate: '2026-11-10',
    paymentOverdue: false,
    quote: { quoteNo: 'Q-261105-0001', revisionNo: 2 },
    itemsTotal: 25012,
    total: 25000,
    vat: 2500,
    vatRate: 0.1,
    leadTimeBusinessDays: 5,
    expectedDueDate: '2026-11-12',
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
        fileId: 'fil_1',
        fileName: 'cap.stl',
        unitPrice: 8337,
        quantityDiscountRate: 1,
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

  it('견적서: 품목은 이름·조건·고객 금액만, 합계 3줄 (원가·마진·품목 합계 없음, 4차 QA 11번)', () => {
    const doc = quoteDocument(quote(), names, NOW, PARTIES);
    expect(doc.number).toBe('Q-261105-0001 (r2)');
    expect(doc.notes[0]).toContain('청구 금액입니다.');
    expect(doc.rows[0]).toEqual([
      '1',
      ['bracket-1.stl', '일반 회색 레진 · 레이어 0.1mm', '후공정: 샌딩, 도색'],
      '1,200',
      '12,345',
      '5%',
      '5,000',
      '1,234,567',
    ]);
    expect(doc.totals).toEqual([
      ['공급가', '2,469,100'],
      ['부가세', '246,910'],
      ['합계', '2,716,010원'],
    ]);
    expect(doc.meta).toContainEqual([
      '주문 기한',
      '2026년 11월 12일 오후 2:30',
    ]);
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
      PARTIES,
    );
    expect(doc.meta).toContainEqual(['상태', '주문 기한 지남']);
    expect(doc.notes).toEqual([
      expect.stringContaining('공급가'),
      '최소 주문 금액(부가세 포함)까지 12,800원이 부족하여 주문이 제한됩니다.',
      '본 견적서는 주문 기한이 지났습니다. 주문하시려면 견적을 다시 받으시기 바랍니다.',
    ]);
    expect(doc.rows[0]![1]).toContain('STD_GREY · 레이어 0.1mm');
    expect(doc.rows[0]![1]).toContain('후공정: SANDING, PAINT');
  });

  it('공급자(.env)·받는 분은 표 위 첫 줄, 빈 공급자는 줄을 빼고 이름 없으면 -, 직인 경로는 그대로', () => {
    const doc = quoteDocument(quote(), names, NOW, {
      supplier: {
        name: 'flickdone 주식회사 (더미)',
        businessNumber: '000-00-00000',
        address: '서울특별시 강남구 테헤란로 0 (더미)',
        sealImage: 'seal.png',
      },
      recipient: '김오리',
    });
    expect(doc.meta.slice(0, 2)).toEqual([
      [
        '공급자',
        'flickdone 주식회사 (더미) · 사업자번호 000-00-00000 · 서울특별시 강남구 테헤란로 0 (더미)',
      ],
      ['받는 분', '김오리'],
    ]);
    expect(doc.seal).toBe('seal.png');
    const bare = orderDocument(order(), names, NOW, PARTIES);
    expect(bare.meta.slice(0, 2)).toEqual([
      ['구매자', '-'],
      ['받는 분', '-'],
    ]);
    expect(bare.meta.map(([label]) => label)).not.toContain('공급자');
    expect(bare.seal).toBeUndefined();
  });

  it('주문서 희망 납기: 고른 날짜, 없으면 예상 납기에 (기본 납기), 그것도 없으면 없음 (5차 QA)', () => {
    const due = (patch: Partial<MemberOrderDetail>) =>
      orderDocument(order(patch), names, NOW, PARTIES).meta.find(
        ([label]) => label === '희망 납기',
      )?.[1];
    expect(due({ requestedDueDate: '2026-11-20' })).toBe('2026-11-20');
    expect(due({ requestedDueDate: null })).toBe('2026-11-12 (기본 납기)');
    expect(due({ requestedDueDate: null, expectedDueDate: null })).toBe('없음');
  });

  it('주문서는 공급자 정보가 있어도 공급자 줄을 두지 않는다 (5차 QA)', () => {
    const doc = orderDocument(order(), names, NOW, {
      supplier: {
        name: 'flickdone 주식회사 (더미)',
        businessNumber: '000-00-00000',
        address: '서울특별시 강남구 테헤란로 0 (더미)',
      },
      buyer: '김구매',
      recipient: '박받음',
    });
    expect(doc.meta.map(([label]) => label)).not.toContain('공급자');
    expect(doc.meta[0]).toEqual(['구매자', '김구매']);
  });

  it('주문서: 품목 번호는 끝자리, 후공정 없음, 할인 없으면 -, 합계 = 청구 금액', () => {
    const doc = orderDocument(order(), names, NOW, PARTIES);
    expect(doc.number).toBe('ORD-261105-0003');
    expect(doc.notes).toEqual([
      '품목 금액은 부가세 별도 공급가액이며, 합계는 공급가액에 부가세를 포함한 청구 금액입니다.',
    ]);
    expect(doc.notes[0]).toBe(
      quoteDocument(quote(), names, NOW, PARTIES).notes[0],
    );
    expect(doc.rows).toEqual([
      [
        '01',
        ['cap.stl', '일반 회색 레진 · 레이어 0.05mm', '후공정: 없음'],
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
    // 주문서도 반올림 전 품목 합계는 두지 않는다 (4차 QA 11번)
    expect(doc.totals.map(([label]) => label)).toEqual([
      '공급가',
      '부가세',
      '합계',
    ]);
  });

  it('주문서: 결제 전 취소는 결제 없음, 재제작 추가 청구는 합계와 따로 표시', () => {
    expect(
      orderDocument(order({ status: 'CANCELLED' }), names, NOW, PARTIES).meta,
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
      PARTIES,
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
    const pdf = await renderPdf(quoteDocument(many, names, NOW, PARTIES));
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+NanumGothic\b/);
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+NanumGothicBold\b/);
    expect(text.match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(3);
  });

  it('후공정은 세 개씩 한 줄로 나눠 쪽을 넘길 수 있게 한다', () => {
    const codes = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const item = quote().items[0]!;
    const doc = quoteDocument(
      quote({
        items: [{ ...item, options: { ...item.options, finishCodes: codes } }],
      }),
      new Map(),
      NOW,
      PARTIES,
    );
    expect(doc.rows[0]![1]).toEqual([
      'bracket-1.stl',
      'STD_GREY · 레이어 0.1mm',
      '후공정: A, B, C,',
      'D, E, F,',
      'G',
    ]);
  });

  it('PDF: 한 쪽보다 긴 품목은 번호·금액을 첫 쪽에, 나머지 줄은 표 제목·번호와 함께 다음 쪽에 (255자 파일 이름 + 100자 후공정 20개, MR !197 리뷰)', async () => {
    const finishes = Array.from({ length: 20 }, (_, i) => `F${i}`);
    const longNames: MasterNames = new Map(
      finishes.map((code, i) => [
        `F:${code}`,
        `${i}-${'아주 긴 후공정 이름 '.repeat(9)}`.slice(0, 100),
      ]),
    );
    const item = quote().items[0]!;
    const long = {
      ...item,
      itemNo: 2,
      file: { fileId: 'f', name: `${'가'.repeat(251)}.stl` },
      options: { ...item.options, quantity: 77, finishCodes: finishes },
      price: { ...item.price!, lineTotal: 7777777 },
    };
    const doc = quoteDocument(
      quote({ items: [item, long, { ...item, itemNo: 3 }] }),
      longNames,
      NOW,
      PARTIES,
    );
    // 글자를 그린 쪽 번호 = 그 전에 넘긴 쪽 수 + 1
    const text = jest.spyOn(PDFDocument.prototype, 'text');
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    try {
      await renderPdf(doc);
      const turns = addPage.mock.invocationCallOrder;
      const drawn = text.mock.calls.map((args, k) => ({
        text: String(args[0]),
        page:
          1 + turns.filter((t) => t < text.mock.invocationCallOrder[k]!).length,
      }));
      const pagesOf = (match: (t: string) => boolean) => [
        ...new Set(drawn.filter((d) => match(d.text)).map((d) => d.page)),
      ];
      const start = pagesOf((t) => t.startsWith('가가가'));
      const last = pagesOf((t) => t.includes('19-아주'));
      expect(start).toHaveLength(1);
      expect(last[0]).toBeGreaterThan(start[0]!);
      // 번호·수량·금액은 품목 첫 줄과 같은 쪽에 한 번만
      expect(pagesOf((t) => t === '77')).toEqual(start);
      expect(pagesOf((t) => t === '7,777,777')).toEqual(start);
      // 이어 그린 쪽마다 표 제목과 번호를 다시 쓴다
      for (let page = start[0]! + 1; page <= last[0]!; page++) {
        expect(pagesOf((t) => t === '품목 · 조건')).toContain(page);
        expect(pagesOf((t) => t === '2')).toContain(page);
      }
    } finally {
      text.mockRestore();
      addPage.mockRestore();
    }
  });
});

describe('견적서 받는 분 (5차 QA 리뷰)', () => {
  it('주문 배송지가 생겨도 견적서에는 구매자 이름과 연락처를 표시한다', async () => {
    let ordered = false;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          const rows =
            table === tables.quotes
              ? [{ name: '김구매', phone: '01012345678' }]
              : table === tables.orders && ordered
                ? [{ recipientName: '박배송', phone: '010-9876-5432' }]
                : [];
          return {
            innerJoin() {
              return this;
            },
            where() {
              return this;
            },
            orderBy() {
              return this;
            },
            limit() {
              return this;
            },
            then(
              resolve: (value: unknown[]) => unknown,
              reject?: (error: unknown) => unknown,
            ) {
              return Promise.resolve(rows).then(resolve, reject);
            },
          };
        },
      }),
    } as unknown as Db;
    const render = jest
      .spyOn(pdfRenderer, 'renderPdf')
      .mockResolvedValue(Buffer.from('pdf-test'));
    try {
      const sameQuote = quote();
      await QuoteService.documentPdf(db, undefined, sameQuote);
      ordered = true;
      await QuoteService.documentPdf(db, undefined, sameQuote);
      expect(render).toHaveBeenCalledTimes(2);
      for (const [document] of render.mock.calls) {
        expect(document.meta).toContainEqual([
          '받는 분',
          '김구매 · 010-1234-5678',
        ]);
        expect(JSON.stringify(document.meta)).not.toContain('박배송');
      }
    } finally {
      render.mockRestore();
    }
  });
});

describe('주문서 구매자 (5차 QA 17)', () => {
  it.each([
    [{ name: '김구매', phone: '01012345678' }, '김구매 · 010-1234-5678'],
    [{ name: '김구매', phone: null }, '김구매'],
    [null, '-'],
  ])(
    '구매자 정보 %p와 배송 수령인을 별도 행에 표시한다',
    async (owner, expected) => {
      const selectOwner = jest.fn(() => ({
        from: () => ({
          innerJoin() {
            return this;
          },
          where: () => Promise.resolve(owner ? [owner] : []),
        }),
      }));
      const db = {
        transaction: async (work: (tx: unknown) => Promise<unknown>) =>
          work({ select: selectOwner }),
        select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      } as unknown as Db;
      const orderReader = OrderQueryService as unknown as {
        memberDetail: () => Promise<MemberOrderDetail>;
      };
      const detail = jest.spyOn(orderReader, 'memberDetail').mockResolvedValue(
        order({
          shipping: {
            recipientName: '박배송',
            phone: '01098765432',
            postalCode: '12345',
            address1: '테스트 배송지',
            address2: null,
            note: null,
          },
        }),
      );
      const render = jest
        .spyOn(pdfRenderer, 'renderPdf')
        .mockResolvedValue(Buffer.from('pdf-test'));
      try {
        await OrderQueryService.documentPdf(db, undefined, 'ord_1');
        expect(selectOwner).toHaveBeenCalledWith({
          name: tables.users.name,
          phone: tables.users.phone,
        });
        expect(render.mock.calls[0]![0].meta).toContainEqual([
          '구매자',
          expected,
        ]);
        expect(render.mock.calls[0]![0].meta.slice(0, 2)).toEqual([
          ['구매자', expected],
          ['받는 분', '박배송 · 010-9876-5432'],
        ]);
      } finally {
        detail.mockRestore();
        render.mockRestore();
      }
    },
  );
});

describe('recipientText (5차 QA 17)', () => {
  it.each([
    ['김오리', '01012345678', '김오리 · 010-1234-5678'],
    ['김오리', null, '김오리'],
    [null, '021234567', '02-123-4567'],
    [null, null, null],
  ])(
    '견적서 회원 이름 %s와 연락처 %s를 함께 표시한다',
    (name, phone, expected) => {
      const doc = quoteDocument(quote(), names, NOW, {
        supplier: {},
        recipient: recipientText({ recipientName: name, phone }, null),
      });
      expect(doc.meta[0]).toEqual(['받는 분', expected ?? '-']);
    },
  );
  it('이름과 연락처를 하이픈 형식으로 함께 표시한다', () => {
    expect(
      recipientText(
        { recipientName: '박받음', phone: '01098765432' },
        '김오리',
      ),
    ).toBe('박받음 · 010-9876-5432');
    expect(
      recipientText({ recipientName: '박받음', phone: '021234567' }, null),
    ).toBe('박받음 · 02-123-4567');
  });

  it('연락처 정보가 없으면 전달한 회원 이름, 그것도 없으면 null(-)', () => {
    expect(recipientText(null, '김오리')).toBe('김오리');
    expect(recipientText(undefined, null)).toBeNull();
  });

  it('주문서는 구매자 아래에 배송지 받는 분 이름·연락처를 표시한다', () => {
    const doc = orderDocument(order(), names, NOW, {
      supplier: {},
      buyer: recipientText(
        { recipientName: '김구매', phone: '01012345678' },
        null,
      ),
      recipient: recipientText(
        { recipientName: '박받음', phone: '01098765432' },
        null,
      ),
      destination: destinationText({
        postalCode: '06236',
        address1: '서울 강남구 테헤란로 212',
        address2: '멀티캠퍼스 12층',
      }),
    });
    expect(doc.meta.slice(0, 3)).toEqual([
      ['구매자', '김구매 · 010-1234-5678'],
      ['받는 분', '박받음 · 010-9876-5432'],
      ['받는 곳', '(06236) 서울 강남구 테헤란로 212 멀티캠퍼스 12층'],
    ]);
  });

  it('받는 곳은 우편번호·주소·상세 주소 순이고 빈 칸은 빼며, 배송 정보가 없으면 null (5차 QA)', () => {
    expect(
      destinationText({
        postalCode: ' 06236 ',
        address1: ' 서울 강남구 테헤란로 212 ',
        address2: null,
      }),
    ).toBe('(06236) 서울 강남구 테헤란로 212');
    expect(
      destinationText({ postalCode: '', address1: '서울', address2: '  ' }),
    ).toBe('서울');
    expect(destinationText(null)).toBeNull();
    expect(destinationText(undefined)).toBeNull();
  });

  it('배송 정보가 없는 기존 주문은 받는 분·받는 곳을 -로 표시한다', () => {
    const doc = orderDocument(order(), names, NOW, {
      supplier: {},
      buyer: '김구매 · 010-1234-5678',
      recipient: recipientText(null, null),
      destination: destinationText(null),
    });
    expect(doc.meta.slice(0, 3)).toEqual([
      ['구매자', '김구매 · 010-1234-5678'],
      ['받는 분', '-'],
      ['받는 곳', '-'],
    ]);
  });
});
