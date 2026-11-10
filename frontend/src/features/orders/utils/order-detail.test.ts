import { describe, expect, it } from 'vitest';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import {
  acknowledgedRuleText,
  expectedDueText,
  hasRemake,
  itemConditionParts,
  orientationLabel,
  paymentAmountText,
  paymentLabel,
  remakeChargeTotal,
  reviewFlagLabel,
  shouldAskPayment,
  vatPercent,
} from './order-detail';
import { orderDetail, orderItem, orderPayment } from './test-order';

const names: CatalogNames = {
  materials: new Map([['ABS_LIKE', 'ABS 유사 레진']]),
  finishes: new Map([
    ['SANDING', { name: '샌딩', required: false }],
    ['SUPPORT_REMOVAL', { name: '서포트 제거', required: true }],
  ]),
};

describe('품목 조건', () => {
  it('재질 · 고른 후공정 · 레이어 두께를 이름으로 보이고 기본 후공정은 뺀다', () => {
    expect(itemConditionParts(orderItem(), names)).toEqual([
      'ABS 유사 레진',
      '샌딩',
      '레이어 0.1 mm',
    ]);
  });

  it('이름을 못 받았으면 코드 대신 대체 문구로 보이고, 기본 후공정도 구분하지 못해 개수로 센다', () => {
    expect(itemConditionParts(orderItem(), null)).toEqual([
      '선택한 재질',
      '선택한 후처리 2개',
      '레이어 0.1 mm',
    ]);
  });

  it('카탈로그에 없는 code는 코드 대신 대체 문구로, 아는 이름은 그대로 둔다', () => {
    expect(
      itemConditionParts(
        orderItem({
          materialCode: 'OLD_RESIN',
          finishCodes: ['POLISH', 'SANDING'],
        }),
        names,
      ),
    ).toEqual(['선택한 재질', '샌딩', '선택한 후처리', '레이어 0.1 mm']);
  });

  it('운영자 화면은 이름을 못 찾으면 코드 그대로 둔다', () => {
    expect(
      itemConditionParts(
        orderItem({ materialCode: 'OLD_RESIN', finishCodes: ['POLISH'] }),
        names,
        'operator',
      ),
    ).toEqual(['OLD_RESIN', 'POLISH', '레이어 0.1 mm']);
    expect(orientationLabel('Z_UP', 'operator')).toBe('Z_UP');
    expect(
      acknowledgedRuleText(
        orderItem({ acknowledgedWarnRules: ['NEW_RULE' as never] }),
        'operator',
      ),
    ).toBe('NEW_RULE');
    expect(
      paymentLabel(orderPayment({ kind: 'CREDIT' as never }), 'operator'),
    ).toBe('CREDIT ORDER');
  });

  it('출력 방향: 한글로 보이고 모르는 값은 대체 문구', () => {
    expect(orientationLabel('ORIGINAL')).toBe('원래 방향');
    expect(orientationLabel('X_UP')).toBe('X축 세움');
    expect(orientationLabel('Y_UP')).toBe('Y축 세움');
    expect(orientationLabel('Z_UP')).toBe('지정한 방향');
    expect(orientationLabel('constructor')).toBe('지정한 방향');
  });
});

describe('검토 표시 · DFM 경고 동의', () => {
  it('검토 표시: 알려진 값은 문구로, 명세에 없는 값은 고객에게 대체 문구 · 운영자에게 코드 그대로 보인다', () => {
    expect(reviewFlagLabel('DUE_DATE_AT_RISK')).toBe(
      '예상 납기가 희망 납기보다 늦어요',
    );
    expect(reviewFlagLabel('NEW_FLAG')).toBe('운영자가 확인할 내용이 있어요');
    expect(reviewFlagLabel('constructor')).toBe(
      '운영자가 확인할 내용이 있어요',
    );
    expect(reviewFlagLabel('NEW_FLAG', 'operator')).toBe('NEW_FLAG');
  });

  it('동의한 DFM 경고 규칙: 이름을 · 로 잇고 없으면 null', () => {
    expect(acknowledgedRuleText(orderItem())).toBeNull();
    expect(
      acknowledgedRuleText(
        orderItem({ acknowledgedWarnRules: ['MIN_WALL', 'ENCLOSED_CAVITY'] }),
      ),
    ).toBe('최소 벽 두께 · 밀폐 공동');
  });
});

describe('금액 · 납기', () => {
  it('부가세율을 퍼센트로 보인다', () => {
    expect(vatPercent(0.1)).toBe('10%');
    expect(vatPercent(0.075)).toBe('7.5%');
  });

  it('예상 납기: 재제작 납기가 있으면 그 날짜, 없으면 제작 기간(영업일), 둘 다 없으면 없음', () => {
    const base = orderDetail();
    expect(expectedDueText(base)).toBe('제작 기간 6영업일');
    expect(
      expectedDueText({
        ...base,
        remakeCharge: { ...base.remakeCharge, dueDate: '2026-11-14' },
      }),
    ).toBe('11월 14일');
    expect(expectedDueText({ ...base, leadTimeBusinessDays: null })).toBeNull();
  });

  it('재제작: 되돌아간 적이 있거나 청구가 있을 때만 보이고 청구 합계는 공급가 + 부가세다', () => {
    const base = orderDetail();
    expect(hasRemake(base)).toBe(false);
    expect(hasRemake({ ...base, remakeCount: 1 })).toBe(true);
    const charged = {
      ...base,
      remakeCharge: { ...base.remakeCharge, totalKrw: 84_000, vatKrw: 8_400 },
    };
    expect(hasRemake(charged)).toBe(true);
    expect(remakeChargeTotal(charged)).toBe(92_400);
  });
});

describe('결제 안내를 보일지', () => {
  const ready = (items = [orderPayment()]) =>
    ({ status: 'ready', data: items, stale: false }) as const;
  const unpaid = { status: 'RECEIVED', paymentStatus: 'UNPAID' } as const;

  it('결제 전 진행 중 주문이고 결제 기록이 없으면 보인다', () => {
    expect(shouldAskPayment(unpaid, ready([]), false)).toBe(true);
    expect(shouldAskPayment(unpaid, { status: 'loading' }, false)).toBe(true);
    expect(
      shouldAskPayment(
        unpaid,
        { status: 'error', error: new Error('x') },
        false,
      ),
    ).toBe(true);
  });

  it('주문 상세를 최신으로 받지 못했으면 결제 상태가 바뀌었을 수 있어 보이지 않는다', () => {
    expect(shouldAskPayment(unpaid, ready([]), true)).toBe(false);
  });

  it('성공한 주문 대금 결제 기록이 있으면 상세가 UNPAID여도 보이지 않는다', () => {
    expect(shouldAskPayment(unpaid, ready(), false)).toBe(false);
  });

  it('실패한 결제 · 환불 · 재제작 추가 결제 기록만으로는 숨기지 않는다', () => {
    expect(
      shouldAskPayment(
        unpaid,
        ready([
          orderPayment({ status: 'FAILED' }),
          orderPayment({ kind: 'REFUND' }),
          orderPayment({ purpose: 'REMAKE' }),
        ]),
        false,
      ),
    ).toBe(true);
  });

  it('결제가 끝났거나 취소 · 반려된 주문은 보이지 않는다', () => {
    expect(
      shouldAskPayment(
        { status: 'RECEIVED', paymentStatus: 'PAID' },
        ready([]),
        false,
      ),
    ).toBe(false);
    for (const status of ['CANCELLED', 'REJECTED'] as const) {
      expect(
        shouldAskPayment({ status, paymentStatus: 'UNPAID' }, ready([]), false),
      ).toBe(false);
    }
  });
});

describe('결제 내역 문구', () => {
  it('결제 · 환불 × 주문 대금 · 재제작 추가 청구를 구분한다', () => {
    expect(paymentLabel(orderPayment())).toBe('주문 대금 결제');
    expect(paymentLabel(orderPayment({ purpose: 'REMAKE' }))).toBe(
      '재제작 추가 결제',
    );
    expect(paymentLabel(orderPayment({ kind: 'REFUND' }))).toBe(
      '주문 대금 환불',
    );
    expect(
      paymentLabel(orderPayment({ kind: 'REFUND', purpose: 'REMAKE' })),
    ).toBe('재제작 추가 환불');
  });

  it('실패한 기록은 실패를 붙이고, 모르는 값은 코드 대신 대체 문구로 보인다', () => {
    expect(paymentLabel(orderPayment({ status: 'FAILED' }))).toBe(
      '주문 대금 결제 실패',
    );
    expect(paymentLabel(orderPayment({ kind: 'CREDIT' as never }))).toBe(
      '결제 기록',
    );
    expect(paymentLabel(orderPayment({ purpose: 'TIP' as never }))).toBe(
      '결제',
    );
    expect(
      paymentLabel(orderPayment({ kind: 'REFUND', purpose: 'TIP' as never })),
    ).toBe('환불');
  });

  it('환불 금액 앞에는 빼기를 붙인다', () => {
    expect(paymentAmountText(orderPayment())).toBe('1,821,160원');
    expect(paymentAmountText(orderPayment({ kind: 'REFUND' }))).toBe(
      '−1,821,160원',
    );
  });
});
