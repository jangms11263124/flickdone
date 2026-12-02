import { describe, expect, it } from 'vitest';
import type {
  CatalogNames,
  DfmCheck,
  QuoteSheet,
  QuoteSheetItem,
} from '../api/quote-sheet-api';
import {
  customerMeasureText,
  dfmMeasureText,
  dfmNoticeOnly,
  dfmRuleName,
  operatorDfmRuleName,
  explanationsUpdated,
  isExpired,
  isReviewStatus,
  itemConditions,
  itemNoLabel,
  itemTitle,
  lineBreakdown,
  minimumOrderAmount,
  orderBlockedReason,
  revisionLabel,
  warnCount,
} from './quote-sheet';
import { sheetItem } from './test-quote-sheet';

// docs/api.md 5장 GET /quotes/{quoteNo} 샘플 (계산 공식 P02 · P03 · P04, Q02)
const P02 = {
  unitPrice: 1115,
  quantityDiscountRate: 0.95,
  lineFixedCost: 2000,
  lineTotal: 12593,
};

function check(overrides: Partial<DfmCheck>): DfmCheck {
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

const summary: QuoteSheet['summary'] = {
  itemsTotal: 1655621,
  total: 1655600,
  vat: 165560,
  totalWithVat: 1821160,
  minimumOrderMet: true,
  shortfallKrw: 0,
  leadTimeBusinessDays: 6,
  expectedDueDate: '2026-10-28',
  partial: false,
};

function quote(overrides: Partial<QuoteSheet>): QuoteSheet {
  return {
    quoteNo: 'Q-261020-0007',
    status: 'QUOTED',
    currency: 'KRW',
    requestText: null,
    customerNote: null,
    requestedDueDate: null,
    expiresAt: '2026-11-03T05:30:00Z',
    revisionNo: 1,
    items: [],
    summary,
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

describe('lineBreakdown', () => {
  it('단가 × 수량 − 수량 할인 + 후처리가 품목 금액과 1원까지 맞는다', () => {
    const line = lineBreakdown(P02, 10);

    expect(line).toEqual({
      unitPrice: 1115,
      quantity: 10,
      subtotal: 11150,
      discountPercent: 5,
      discount: 557,
      finishing: 2000,
      total: 12593,
    });
    expect(line.subtotal! - line.discount! + line.finishing).toBe(line.total);
  });

  it.each([
    [
      {
        unitPrice: 13268,
        quantityDiscountRate: 0.95,
        lineFixedCost: 2000,
        lineTotal: 254092,
      },
      20,
      13268,
    ],
    [
      {
        unitPrice: 51368,
        quantityDiscountRate: 0.9,
        lineFixedCost: 2000,
        lineTotal: 1388936,
      },
      30,
      154104,
    ],
  ])('샘플 품목 %#의 할인 금액', (price, quantity, discount) => {
    expect(lineBreakdown(price, quantity).discount).toBe(discount);
  });

  it('할인이 없으면 0%, 0원', () => {
    const line = lineBreakdown(
      {
        unitPrice: 5000,
        quantityDiscountRate: 1,
        lineFixedCost: 2000,
        lineTotal: 12000,
      },
      2,
    );

    expect(line.discountPercent).toBe(0);
    expect(line.discount).toBe(0);
  });

  it('수량이 없거나 식이 맞지 않는 금액(운영자 수동 금액)이면 할인 금액을 비운다', () => {
    expect(lineBreakdown(P02, null)).toMatchObject({
      subtotal: null,
      discount: null,
    });
    expect(lineBreakdown({ ...P02, lineTotal: 20000 }, 10).discount).toBeNull();
    // 1,000원 × 10개 · 5% 할인이면 500원인데 품목 금액에서 구하면 3,000원 → 수량 할인이라고 보이지 않는다
    expect(
      lineBreakdown(
        {
          unitPrice: 1000,
          quantityDiscountRate: 0.95,
          lineFixedCost: 2000,
          lineTotal: 9000,
        },
        10,
      ).discount,
    ).toBeNull();
  });
});

describe('견적서 표시', () => {
  it('품목 번호와 차수', () => {
    expect(itemNoLabel(1)).toBe('01');
    expect(itemNoLabel(12)).toBe('12');
    expect(revisionLabel(2)).toBe('2번째 견적');
  });

  it('품목 제목. 파일 이름이 없으면 이름 없는 파일', () => {
    const file = { fileId: 'fil_1', name: 'bracket.stl' };
    expect(itemTitle({ itemNo: 2, file })).toBe('02 bracket.stl');
    expect(itemTitle({ itemNo: 2, file: { ...file, name: null } })).toBe(
      '02 이름 없는 파일',
    );
  });

  it('검토 중 · 반려만 06 안내로 나눈다', () => {
    expect(isReviewStatus('IN_REVIEW')).toBe(true);
    expect(isReviewStatus('REJECTED')).toBe(true);
    expect(isReviewStatus('QUOTED')).toBe(false);
    expect(isReviewStatus('EXPIRED')).toBe(false);
  });

  it('WARN 규칙 수를 센다', () => {
    expect(
      warnCount({
        verdict: 'FAIL',
        checks: [
          check({ verdict: 'WARN' }),
          check({ verdict: 'FAIL' }),
          check({ verdict: 'WARN' }),
          check({ verdict: 'PASS' }),
        ],
      }),
    ).toBe(2);
  });

  it('WARN이 있고 모두 동의가 필요 없을 때만 안내 품목 (S15P31D110-368)', () => {
    const dfm = (checks: DfmCheck[]) => ({ verdict: 'WARN' as const, checks });
    expect(dfmNoticeOnly(dfm([check({}), check({ verdict: 'PASS' })]))).toBe(
      true,
    );
    expect(dfmNoticeOnly(dfm([check({}), check({ ackRequired: true })]))).toBe(
      false,
    );
    expect(dfmNoticeOnly(dfm([]))).toBe(false);
    expect(dfmNoticeOnly(dfm([check({ verdict: 'PASS' })]))).toBe(false);
  });
});

describe('DFM 규칙', () => {
  it('규칙 이름은 와이어프레임 문구, 모르는 규칙은 고객에게 대체 문구 · 운영자에게 code 그대로', () => {
    expect(dfmRuleName('MIN_WALL')).toBe('최소 벽 두께');
    expect(dfmRuleName('NEW_RULE')).toBe('기타 제작 검사');
    expect(dfmRuleName('constructor')).toBe('기타 제작 검사');
    expect(operatorDfmRuleName('MIN_WALL')).toBe('최소 벽 두께');
    expect(operatorDfmRuleName('NEW_RULE')).toBe('NEW_RULE');
  });

  it('고객 화면은 전문 용어 대신 고객 말로, 운영자 화면은 제작 용어 그대로 (S15P31D110-389)', () => {
    const codes = [
      'BUILD_VOLUME',
      'MESH_ERROR',
      'MIN_FEATURE',
      'OVERHANG',
      'ENCLOSED_CAVITY',
    ];
    expect(codes.map(dfmRuleName)).toEqual([
      '장비 크기',
      '파일 형상',
      '가는 돌출부',
      '아래로 기울어진 면',
      '막힌 내부 공간',
    ]);
    expect(codes.map(operatorDfmRuleName)).toEqual([
      '빌드 사이즈',
      '메시 오류',
      '미세 피처',
      '과다 서포트',
      '밀폐 공동',
    ]);
  });

  it('오버행은 비율, 벽 두께 · 디테일은 mm로 보인다', () => {
    expect(
      dfmMeasureText(
        check({ ruleCode: 'OVERHANG', measured: 0.411, threshold: 0.3 }),
      ),
    ).toBe('측정 41% · 기준 30%');
    expect(
      dfmMeasureText(
        check({ ruleCode: 'MIN_WALL', measured: 0.35, threshold: 0.4 }),
      ),
    ).toBe('측정 0.35 mm · 기준 0.4 mm');
    expect(
      dfmMeasureText(
        check({ ruleCode: 'MESH_ERROR', measured: 12, threshold: null }),
      ),
    ).toBe('측정 12');
  });

  it('측정값 · 기준값이 모두 없으면 null', () => {
    expect(dfmMeasureText(check({ ruleCode: 'ENCLOSED_CAVITY' }))).toBeNull();
  });

  it('고객 화면은 있다 · 없다로 재는 밀폐 공동에 측정 0 · 기준 0을 보이지 않고, 운영 문구는 그대로 둔다', () => {
    const cavity = check({
      ruleCode: 'ENCLOSED_CAVITY',
      measured: 0,
      threshold: 0,
    });
    expect(customerMeasureText(cavity)).toBeNull();
    expect(dfmMeasureText(cavity)).toBe('측정 0 · 기준 0');
    expect(
      customerMeasureText(
        check({ ruleCode: 'MIN_WALL', measured: 0.35, threshold: 0.4 }),
      ),
    ).toBe('측정 0.35 mm · 기준 0.4 mm');
  });

  it('같은 상태 · 같은 차수에서 DFM 설명이 바뀌었을 때만 설명이 새로 왔다고 본다', () => {
    const withCheck = (
      source: 'DEFAULT' | 'AI',
      patch: Partial<QuoteSheet> = {},
    ) =>
      quote({
        items: [
          sheetItem(1, [
            check({
              explanation: source === 'AI' ? 'AI 문구' : '기본 문구',
              explanationSource: source,
            }),
          ]),
        ],
        ...patch,
      });
    const before = withCheck('DEFAULT');

    expect(explanationsUpdated(before, withCheck('AI'))).toBe(true);
    expect(explanationsUpdated(before, withCheck('DEFAULT'))).toBe(false);
    expect(
      explanationsUpdated(before, withCheck('AI', { status: 'EXPIRED' })),
    ).toBe(false);
    expect(
      explanationsUpdated(before, withCheck('AI', { revisionNo: 3 })),
    ).toBe(false);
  });
});

describe('itemConditions', () => {
  const names: CatalogNames = {
    materials: new Map([['STD_GREY', '스탠다드 그레이']]),
    finishes: new Map([
      ['BASIC', { name: '기본 후처리', required: true }],
      ['SANDING', { name: '연마', required: false }],
    ]),
  };
  const options: QuoteSheetItem['options'] = {
    materialCode: 'STD_GREY',
    quantity: 20,
    finishCodes: ['BASIC', 'SANDING'],
    layerHeightMm: 0.1,
    orientation: 'ORIGINAL',
  };

  it('재질 · 고른 후공정. 기본 후공정 · 기본 적층 두께는 뺀다', () => {
    expect(itemConditions(options, names)).toEqual(['스탠다드 그레이', '연마']);
  });

  it('고정밀을 골랐으면 고를 때 본 말 그대로 (S15P31D110-389)', () => {
    expect(itemConditions({ ...options, layerHeightMm: 0.05 }, names)).toEqual([
      '스탠다드 그레이',
      '연마',
      '고정밀 출력',
    ]);
  });

  it('이름을 못 불러오면 코드 대신 대체 문구', () => {
    expect(itemConditions(options, null)).toEqual([
      '선택한 재질',
      '선택한 후처리 2개',
    ]);
  });
});

describe('주문하기', () => {
  it('최소 주문 금액은 부가세 포함 합계 + 부족 금액 (4차 QA 7번)', () => {
    expect(
      minimumOrderAmount({
        ...summary,
        totalWithVat: 13860,
        shortfallKrw: 8140,
      }),
    ).toBe(22000);
  });

  it('주문할 수 있는 견적서면 null', () => {
    expect(orderBlockedReason(quote({}))).toBeNull();
  });

  it.each<[string, Partial<QuoteSheet>, string]>([
    ['주문한 견적', { status: 'ACCEPTED' }, '이미 주문한 견적이에요.'],
    [
      '만료',
      { status: 'EXPIRED' },
      '주문 기한이 지난 견적이에요. 새 견적을 받아주세요.',
    ],
    [
      '금액 미정 품목',
      { summary: { ...summary, partial: true } },
      '금액이 정해지지 않은 품목이 있어 아직 주문할 수 없어요.',
    ],
    [
      '최소 주문 금액 미달',
      { summary: { ...summary, minimumOrderMet: false, shortfallKrw: 7400 } },
      '최소 주문 금액까지 7,400원이 모자라요. 조건 바꾸기로 수량을 늘리면 주문할 수 있어요.',
    ],
  ])('%s이면 이유를 보인다', (_, overrides, reason) => {
    expect(orderBlockedReason(quote(overrides))).toBe(reason);
  });

  it('화면을 연 채 유효기간이 지나면 QUOTED도 만료로 본다', () => {
    expect(isExpired(quote({}), true)).toBe(true);
    expect(isExpired(quote({ status: 'ACCEPTED' }), true)).toBe(false);
    expect(orderBlockedReason(quote({}), true)).toBe(
      '주문 기한이 지난 견적이에요. 새 견적을 받아주세요.',
    );
  });
});
