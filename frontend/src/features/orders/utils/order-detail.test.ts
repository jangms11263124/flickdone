import { describe, expect, it } from 'vitest';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import {
  acknowledgedRuleText,
  expectedDueText,
  hasRemake,
  itemConditionParts,
  orderSummaryText,
  orientationLabel,
  paymentAmountText,
  paymentLabel,
  phoneText,
  remakeChargeTotal,
  requestedDueText,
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
  it('재질 · 고른 후공정을 이름으로 보이고 기본 후공정 · 기본 적층 두께는 뺀다', () => {
    expect(itemConditionParts(orderItem(), names)).toEqual([
      'ABS 유사 레진',
      '샌딩',
    ]);
  });

  it('고객 화면은 고정밀을 골랐을 때만 고를 때 본 말로, 운영자 화면은 숫자로 (S15P31D110-389)', () => {
    const precise = orderItem({ layerHeightMm: 0.05 });
    expect(itemConditionParts(precise, names)).toEqual([
      'ABS 유사 레진',
      '샌딩',
      '고정밀 출력',
    ]);
    expect(itemConditionParts(precise, names, 'operator')).toEqual([
      'ABS 유사 레진',
      '샌딩',
      '레이어 0.05 mm',
    ]);
  });

  it('이름을 못 받았으면 코드 대신 대체 문구로 보이고, 기본 후공정도 구분하지 못해 개수로 센다', () => {
    expect(itemConditionParts(orderItem(), null)).toEqual([
      '선택한 재질',
      '선택한 후처리 2개',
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
    ).toEqual(['선택한 재질', '샌딩', '선택한 후처리']);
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
    ).toBe('최소 벽 두께 · 막힌 내부 공간');
    expect(
      acknowledgedRuleText(
        orderItem({ acknowledgedWarnRules: ['MIN_WALL', 'ENCLOSED_CAVITY'] }),
        'operator',
      ),
    ).toBe('최소 벽 두께 · 밀폐 공동');
  });
});

describe('금액 · 납기', () => {
  it('희망 납기: 고른 날짜, 없으면 예상 납기에 (기본 납기), 둘 다 없으면 미입력 (5차 QA)', () => {
    expect(
      requestedDueText(
        orderDetail({
          requestedDueDate: '2099-11-20',
          expectedDueDate: '2026-11-24',
        }),
        'operator',
      ),
    ).toBe('11월 20일');
    expect(
      requestedDueText(
        orderDetail({ requestedDueDate: null, expectedDueDate: '2026-11-24' }),
        'operator',
      ),
    ).toBe('11월 24일 (기본 납기)');
    expect(
      requestedDueText(
        orderDetail({ requestedDueDate: null, expectedDueDate: null }),
        'customer',
      ),
    ).toBe('미입력');
  });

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

describe('07 제목 아래 한 줄', () => {
  const at = (patch: Parameters<typeof orderDetail>[0]) => orderDetail(patch);

  it('결제 안내가 켜지면 입금 기한과 금액만 말한다', () => {
    expect(
      orderSummaryText(
        at({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
        true,
      ),
    ).toBe('10월 23일 (금)까지 1,821,160원을 입금해주세요');
    // 기한이 비어 오면 금액만
    expect(
      orderSummaryText(
        {
          ...at({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
          paymentDueDate: '',
        },
        true,
      ),
    ).toBe('1,821,160원을 입금해주세요');
  });

  it('입금 기한이 있으면 기한까지, 지났으면 지났다고 말한다 (S15P31D110-348)', () => {
    const unpaid = at({ status: 'RECEIVED', paymentStatus: 'UNPAID' });
    expect(
      orderSummaryText({ ...unpaid, paymentDueDate: '2026-11-16' }, true),
    ).toBe('11월 16일 (월)까지 1,821,160원을 입금해주세요');
    expect(
      orderSummaryText(
        { ...unpaid, paymentDueDate: '2026-11-06', paymentOverdue: true },
        true,
      ),
    ).toBe('입금 기한이 지났어요');
  });

  it('결제 전 접수인데 결제 안내를 숨긴 때(최신 아님 · 결제 기록 있음)는 아무 말도 하지 않는다', () => {
    expect(
      orderSummaryText(
        at({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
        false,
      ),
    ).toBeNull();
  });

  it('취소 · 반려는 제목이 상태를 말해 한 줄은 환불이 어디까지 왔는지만 알린다', () => {
    const ended = (
      status: 'CANCELLED' | 'REJECTED',
      paymentStatus: 'UNPAID' | 'PAID' | 'REFUND_REQUESTED' | 'REFUNDED',
    ) => orderSummaryText(at({ status, paymentStatus }), false);
    expect(ended('CANCELLED', 'REFUNDED')).toBe('1,821,160원을 환불했어요');
    expect(ended('CANCELLED', 'REFUND_REQUESTED')).toBe(
      '1,821,160원을 환불하고 있어요',
    );
    expect(ended('CANCELLED', 'PAID')).toBe('환불을 준비하고 있어요');
    expect(ended('REJECTED', 'UNPAID')).toBe('결제 전이라 낼 돈은 없어요');
  });

  it('예상 납기가 오늘(KST)보다 지났으면 지난 날짜를 말하지 않고 늦어지고 있다고 알린다', () => {
    const printing = at({
      status: 'PRINTING',
      statusOccurredAt: '2026-11-01T16:30:00Z',
    });
    expect(orderSummaryText(printing, false, '2026-11-03', '2026-11-11')).toBe(
      '예상보다 늦어지고 있어요',
    );
    expect(
      orderSummaryText(
        at({ status: 'REVIEWING' }),
        false,
        '2026-11-10',
        '2026-11-11',
      ),
    ).toBe('예상보다 늦어지고 있어요');
    // 오늘이 예상 납기면 늦지 않아 날짜 문장 없이 지금 상황만 말한다
    expect(orderSummaryText(printing, false, '2026-11-11', '2026-11-11')).toBe(
      '11월 2일 (월)에 출력을 시작했어요',
    );
  });

  it("예상 납기가 있어도 'OO쯤 보내드려요'는 쓰지 않는다 (QA 후속 2026-11-13, 예상 발송은 금액 카드가 말한다)", () => {
    for (const status of [
      'RECEIVED',
      'REVIEWING',
      'QUEUED',
      'PRINTING',
    ] as const)
      expect(
        orderSummaryText(at({ status }), false, '2026-11-10', '2026-11-09') ??
          '',
      ).not.toContain('보내드려요');
  });

  it('예상 납기가 없으면 날짜 없이: 제작 중은 지금 출력에 들어간 날(재제작 뒤에도 맞게, 한국 날짜), 발송은 발송일', () => {
    expect(
      orderSummaryText(
        at({
          status: 'PRINTING',
          printingStartedAt: '2026-10-20T01:00:00Z',
          statusOccurredAt: '2026-11-01T16:30:00Z',
        }),
        false,
      ),
    ).toBe('11월 2일 (월)에 출력을 시작했어요');
    expect(
      orderSummaryText(
        at({ status: 'SHIPPED', statusOccurredAt: '2026-11-04T02:00:00Z' }),
        false,
        '2026-11-10',
      ),
    ).toBe('11월 4일 (수)에 발송했어요');
    expect(orderSummaryText(at({ status: 'RECEIVED' }), false)).toBe(
      '곧 파일을 확인해요',
    );
    // 제목('파일을 확인하고 있어요' · '출력 순서를 기다려요')과 같은 말을 되풀이하지 않는다
    expect(orderSummaryText(at({ status: 'REVIEWING' }), false)).toBeNull();
    expect(orderSummaryText(at({ status: 'QUEUED' }), false)).toBeNull();
    expect(
      orderSummaryText(at({ status: 'COMPLETED' }), false, '2026-11-10'),
    ).toBe('곧 보내드려요');
  });

  it('재제작 추가 결제를 기다리는 제작 대기는 결제 뒤 다시 만든다고 알린다', () => {
    const order = at({ status: 'QUEUED' });
    expect(
      orderSummaryText(
        { ...order, remakeCharge: { ...order.remakeCharge, pending: true } },
        false,
      ),
    ).toBe('추가 결제가 확인되면 다시 만들어요');
  });

  it('재제작 추가 금액이 남았으면 그 금액을 입금하라고 말한다 (S15P31D110-348)', () => {
    const order = at({ status: 'QUEUED' });
    const pending = {
      ...order,
      remakeCharge: {
        totalKrw: 5000,
        vatKrw: 500,
        paidKrw: 0,
        pending: true,
        dueDate: '2026-11-18',
      },
    };
    expect(orderSummaryText(pending, false)).toBe(
      '추가 금액 5,500원을 입금해주세요',
    );
    // 일부를 냈으면 남은 금액만
    expect(
      orderSummaryText(
        {
          ...pending,
          remakeCharge: { ...pending.remakeCharge, paidKrw: 2000 },
        },
        false,
      ),
    ).toBe('추가 금액 3,500원을 입금해주세요');
    // 상세가 최신이 아니면 이미 낸 돈을 다시 내라고 하지 않는다
    expect(orderSummaryText(pending, false, null, '2026-11-11', false)).toBe(
      '추가 결제가 확인되면 다시 만들어요',
    );
  });

  it('예상 납기가 있어도 추가 결제를 기다리는 제작 대기는 결제 뒤 다시 만든다고 알린다', () => {
    const order = at({ status: 'QUEUED' });
    expect(
      orderSummaryText(
        { ...order, remakeCharge: { ...order.remakeCharge, pending: true } },
        false,
        '2026-11-10',
      ),
    ).toBe('추가 결제가 확인되면 다시 만들어요');
  });

  it('명세에 없는 상태면 아무 말도 하지 않는다', () => {
    expect(
      orderSummaryText({ ...at({}), status: 'UNKNOWN' as 'RECEIVED' }, false),
    ).toBeNull();
  });
});

describe('연락처 꼴', () => {
  it('휴대폰 · 서울 · 지역 번호를 끊어 보이고 모르는 꼴은 그대로 둔다', () => {
    expect(phoneText('01012345678')).toBe('010-1234-5678');
    expect(phoneText('0101234567')).toBe('010-123-4567');
    expect(phoneText('0212345678')).toBe('02-1234-5678');
    expect(phoneText('0311234567')).toBe('031-123-4567');
    expect(phoneText('1588')).toBe('1588');
  });
});
