import { Clock } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import {
  ORDER_STATUSES,
  QUOTE_STATUSES,
  customerOrderWords,
  dfmCheckDisplay,
  dfmVerdictDisplay,
  orderProgressDisplay,
  orderStatusDisplay,
  orderStatusName,
  paymentStatusDisplay,
  paymentStatusName,
  quoteStatusDisplay,
  type OrderStatus,
  type PaymentStatus,
  type QuoteStatus,
} from './status-display';

// 고객 화면 tone은 뜻(진행 중 plain · 끝남 muted · 할 일 warning · 문제 danger), pill은 배지 바탕 (S15P31D110-326)
const pillOf = (pill: string | undefined) => (pill ? { pill } : {});

describe('견적 상태 (고객 화면: 진행 중 파랑 · 끝남 회색 바탕, 문제는 빨강)', () => {
  it.each<[QuoteStatus, string, string, string | undefined]>([
    ['DRAFT', '작성 중', 'plain', 'info'],
    ['IN_REVIEW', '검토 중', 'plain', 'info'],
    ['QUOTED', '견적 도착', 'plain', 'info'],
    ['ACCEPTED', '주문 완료', 'muted', 'neutral'],
    ['REJECTED', '견적 불가', 'danger', undefined],
    ['EXPIRED', '만료', 'muted', 'neutral'],
  ])('%s → %s (%s · %s)', (status, label, tone, pill) => {
    expect(quoteStatusDisplay(status)).toEqual({
      label,
      tone,
      icon: null,
      ...pillOf(pill),
    });
  });
});

describe('주문 상태 (고객 화면, 진행 상황 단계 이름)', () => {
  it.each<[OrderStatus, string, string, string | undefined]>([
    ['RECEIVED', '주문 접수', 'plain', 'info'],
    ['REVIEWING', '파일 확인 중', 'plain', 'info'],
    ['QUEUED', '출력 대기', 'plain', 'info'],
    ['PRINTING', '제작 중', 'plain', 'info'],
    ['COMPLETED', '제작 완료', 'plain', 'info'],
    // 끝났지만 잘된 끝이라 초록 바탕(07 제목 점과 같은 색)
    ['SHIPPED', '발송 완료', 'muted', 'success'],
    ['CANCELLED', '주문 취소', 'muted', 'neutral'],
    ['REJECTED', '진행 불가', 'danger', undefined],
  ])('%s → %s (%s · %s)', (status, label, tone, pill) => {
    expect(orderStatusDisplay(status)).toEqual({
      label,
      tone,
      icon: null,
      ...pillOf(pill),
    });
  });
});

describe('결제 상태 (고객 화면: 결제할 차례만 노랑)', () => {
  it.each<[PaymentStatus, string, string, string | undefined]>([
    ['UNPAID', '입금 대기', 'warning', undefined],
    ['PAID', '결제 완료', 'muted', 'neutral'],
    ['REFUND_REQUESTED', '환불 대기', 'plain', 'info'],
    ['REFUNDED', '환불 완료', 'muted', 'neutral'],
  ])('%s → %s (%s · %s)', (status, label, tone, pill) => {
    expect(paymentStatusDisplay(status)).toEqual({
      label,
      tone,
      icon: null,
      ...pillOf(pill),
    });
  });

  it.each<OrderStatus>(['CANCELLED', 'REJECTED'])(
    '%s 주문의 UNPAID는 결제할 차례가 아니라 결제 없음',
    (orderStatus) => {
      expect(paymentStatusDisplay('UNPAID', { orderStatus })).toEqual({
        label: '결제 없음',
        tone: 'muted',
        icon: null,
        pill: 'neutral',
      });
    },
  );

  it('진행 중인 주문의 UNPAID와 취소 주문의 환불 상태는 그대로', () => {
    expect(
      paymentStatusDisplay('UNPAID', { orderStatus: 'RECEIVED' }),
    ).toMatchObject({ label: '입금 대기', tone: 'warning' });
    expect(
      paymentStatusDisplay('REFUND_REQUESTED', { orderStatus: 'CANCELLED' })
        .label,
    ).toBe('환불 대기');
  });

  it('재제작 추가 청구가 남아 있으면 PAID여도 추가 결제 대기(노랑)', () => {
    expect(paymentStatusDisplay('PAID', { remakePending: true })).toEqual({
      label: '추가 결제 대기',
      tone: 'warning',
      icon: null,
    });
    expect(paymentStatusDisplay('PAID', { remakePending: false }).label).toBe(
      '결제 완료',
    );
  });
});

describe('고객 주문 상태 사전 (목록 칩 · 진행 상황 지금 단계 · 주문 상세 제목)', () => {
  it.each<[OrderStatus, string, string]>([
    ['REVIEWING', '파일 확인 중', '파일을 확인하고 있어요'],
    ['QUEUED', '출력 대기', '출력을 기다려요'],
    ['PRINTING', '제작 중', '제작하고 있어요'],
    ['COMPLETED', '제작 완료', '제작을 마쳤어요'],
    ['SHIPPED', '발송 완료', '발송했어요'],
    ['CANCELLED', '주문 취소', '주문을 취소했어요'],
    ['REJECTED', '진행 불가', '주문을 진행할 수 없어요'],
  ])('%s → 이름 %s · 제목 %s', (status, label, headline) => {
    const words = customerOrderWords(status);
    expect(words).toEqual({ label, headline });
    // 이름은 목록 칩 · 진행 상황 단계와 같다
    expect(words.label).toBe(orderStatusDisplay(status).label);
  });

  it('접수는 입금을 기다리는지 확인했는지로 가르고, 추가 결제를 기다리는 출력 대기는 그것을 말한다', () => {
    expect(customerOrderWords('RECEIVED', { paymentAwaited: true })).toEqual({
      label: '입금 대기',
      headline: '입금을 기다려요',
    });
    expect(customerOrderWords('RECEIVED')).toEqual({
      label: '입금 확인',
      headline: '입금을 확인했어요',
    });
    expect(customerOrderWords('QUEUED', { remakePending: true })).toEqual({
      label: '추가 결제 대기',
      headline: '추가 결제를 기다려요',
    });
  });

  it('목록 칩과 같은 말: 입금 전은 입금 대기, 결제한 접수는 입금 확인', () => {
    expect(orderProgressDisplay('RECEIVED', 'UNPAID').label).toBe(
      customerOrderWords('RECEIVED', { paymentAwaited: true }).label,
    );
    expect(orderProgressDisplay('RECEIVED', 'PAID').label).toBe(
      customerOrderWords('RECEIVED').label,
    );
  });

  it('명세에 없는 상태는 이름 상태 확인 중 · 제목 null', () => {
    expect(customerOrderWords('UNKNOWN' as OrderStatus)).toEqual({
      label: '상태 확인 중',
      headline: null,
    });
  });
});

describe('운영 화면의 한글 이름 (문장 · 필터, 고객 이름과 따로)', () => {
  it.each<[OrderStatus, string]>([
    ['RECEIVED', '접수'],
    ['REVIEWING', '확인 중'],
    ['QUEUED', '제작 대기'],
    ['SHIPPED', '출고'],
    ['CANCELLED', '취소'],
    ['REJECTED', '반려'],
  ])('%s → %s', (status, name) => {
    expect(orderStatusName(status)).toBe(name);
  });

  it('결제 전은 결제 대기', () => {
    expect(paymentStatusName('UNPAID')).toBe('결제 대기');
    expect(paymentStatusName('REFUNDED')).toBe('환불 완료');
  });
});

describe('운영자 화면', () => {
  const operator = 'operator' as const;

  it('상태 코드를 그대로 보이고, 완료 · 대기 · 반려를 색으로 나눈다 (기다림은 시계)', () => {
    expect(quoteStatusDisplay('IN_REVIEW', operator)).toEqual({
      label: 'IN_REVIEW',
      tone: 'warning',
      icon: Clock,
    });
    expect(quoteStatusDisplay('QUOTED', operator)).toEqual({
      label: 'QUOTED',
      tone: 'info',
    });
    expect(orderStatusDisplay('PRINTING', operator)).toEqual({
      label: 'PRINTING',
      tone: 'info',
    });
    expect(orderStatusDisplay('SHIPPED', operator)).toEqual({
      label: 'SHIPPED',
      tone: 'success',
    });
    expect(paymentStatusDisplay('PAID', { audience: operator })).toEqual({
      label: 'PAID',
      tone: 'success',
    });
  });

  it('결제는 주문 맥락에 따른 톤을 따른다', () => {
    expect(
      paymentStatusDisplay('UNPAID', {
        audience: operator,
        orderStatus: 'CANCELLED',
      }),
    ).toEqual({ label: 'UNPAID', tone: 'neutral' });
    expect(
      paymentStatusDisplay('PAID', { audience: operator, remakePending: true }),
    ).toEqual({ label: 'PAID', tone: 'warning', icon: Clock });
  });
});

it('명세에 없는 상태값은 고객에게 대체 문구(회색 바탕), 운영자에게 코드 그대로(neutral) 보인다', () => {
  expect(quoteStatusDisplay('ARCHIVED' as QuoteStatus)).toEqual({
    label: '상태 확인 중',
    tone: 'plain',
    icon: null,
    pill: 'neutral',
  });
  expect(orderStatusDisplay('constructor' as OrderStatus, 'operator')).toEqual({
    label: 'constructor',
    tone: 'neutral',
  });
  expect(orderStatusDisplay('ORDERED' as OrderStatus).label).toBe(
    '상태 확인 중',
  );
  expect(dfmVerdictDisplay('ERROR' as 'FAIL')).toEqual({
    label: '운영자 확인',
    tone: 'plain',
    icon: null,
  });
  expect(
    dfmVerdictDisplay('ERROR' as 'FAIL', { audience: 'operator' }),
  ).toEqual({ label: 'ERROR', tone: 'neutral' });
  expect(dfmCheckDisplay('toString' as 'FAIL').label).toBe('운영자 확인');
});

describe('DFM 품목 판정', () => {
  it('고객 화면은 한글, WARN에는 경고 규칙 수를 붙인다', () => {
    expect(dfmVerdictDisplay('PASS')).toEqual({
      label: '제작 가능',
      tone: 'plain',
      icon: null,
    });
    expect(dfmVerdictDisplay('WARN', { warnCount: 3 })).toEqual({
      label: '경고 3개',
      tone: 'warning',
      icon: null,
    });
    expect(dfmVerdictDisplay('WARN')).toMatchObject({ label: '경고' });
    expect(dfmVerdictDisplay('FAIL', { warnCount: 2 })).toEqual({
      label: '제작 어려움',
      tone: 'danger',
      icon: null,
    });
  });

  it('운영자 화면은 PASS · WARN · FAIL 그대로', () => {
    const operator = { audience: 'operator' as const };
    expect(dfmVerdictDisplay('PASS', operator).label).toBe('PASS');
    expect(dfmVerdictDisplay('WARN', { ...operator, warnCount: 3 }).label).toBe(
      'WARN 3',
    );
    expect(dfmVerdictDisplay('FAIL', operator)).toEqual({
      label: 'FAIL',
      tone: 'danger',
    });
  });

  it('판정이 없으면(운영자에게 넘어간 품목) 고객 운영자 확인, 운영자 미판정', () => {
    expect(dfmVerdictDisplay(null)).toEqual({
      label: '운영자 확인',
      tone: 'plain',
      icon: null,
    });
    expect(dfmVerdictDisplay(null, { audience: 'operator' }).label).toBe(
      '미판정',
    );
  });
});

describe('DFM 규칙 판정', () => {
  it.each([
    ['PASS', '통과', 'plain', 'PASS', 'success'],
    ['WARN', '경고', 'warning', 'WARN', 'warning'],
    ['FAIL', '제작 어려움', 'danger', 'FAIL', 'danger'],
  ] as const)(
    '%s → 고객 %s(%s) · 운영자 %s(%s)',
    (verdict, customer, customerTone, operator, operatorTone) => {
      expect(dfmCheckDisplay(verdict)).toEqual({
        label: customer,
        tone: customerTone,
        icon: null,
      });
      expect(dfmCheckDisplay(verdict, 'operator')).toEqual({
        label: operator,
        tone: operatorTone,
      });
    },
  );
});

describe('상태 전체 목록', () => {
  it('필터 선택지는 표의 순서대로 모든 상태', () => {
    expect(QUOTE_STATUSES).toEqual([
      'DRAFT',
      'IN_REVIEW',
      'QUOTED',
      'ACCEPTED',
      'REJECTED',
      'EXPIRED',
    ]);
    expect(ORDER_STATUSES).toEqual([
      'RECEIVED',
      'REVIEWING',
      'QUEUED',
      'PRINTING',
      'COMPLETED',
      'SHIPPED',
      'CANCELLED',
      'REJECTED',
    ]);
  });
});

describe('고객 목록의 상태 한 칸 (주문 상태 + 결제)', () => {
  it('진행 중이고 결제 전이면 입금 대기(노랑), 결제가 끝났으면 주문 상태', () => {
    expect(orderProgressDisplay('RECEIVED', 'UNPAID')).toEqual({
      label: '입금 대기',
      tone: 'warning',
      icon: null,
    });
    expect(orderProgressDisplay('REVIEWING', 'UNPAID').label).toBe('입금 대기');
    expect(orderProgressDisplay('RECEIVED', 'PAID')).toEqual({
      label: '입금 확인',
      tone: 'plain',
      icon: null,
      pill: 'info',
    });
    expect(orderProgressDisplay('REVIEWING', 'PAID')).toEqual({
      label: '파일 확인 중',
      tone: 'plain',
      icon: null,
      pill: 'info',
    });
    expect(orderProgressDisplay('SHIPPED', 'PAID')).toMatchObject({
      label: '발송 완료',
      tone: 'muted',
      pill: 'success',
    });
  });

  it('취소 · 반려는 환불을 한 줄로 붙인다. 반려는 늘 빨강, 취소는 환불 대기면 진행 중(파랑) · 끝나면 회색', () => {
    expect(orderProgressDisplay('REJECTED', 'REFUND_REQUESTED')).toEqual({
      label: '진행 불가 · 환불 대기',
      tone: 'danger',
      icon: null,
    });
    expect(orderProgressDisplay('REJECTED', 'REFUNDED')).toMatchObject({
      label: '진행 불가 · 환불 완료',
      tone: 'danger',
    });
    expect(orderProgressDisplay('CANCELLED', 'REFUND_REQUESTED')).toMatchObject(
      { label: '주문 취소 · 환불 대기', tone: 'plain', pill: 'info' },
    );
    expect(orderProgressDisplay('CANCELLED', 'REFUNDED')).toMatchObject({
      label: '주문 취소 · 환불 완료',
      tone: 'muted',
      pill: 'neutral',
    });
    // 결제 전에 끝났으면 환불이 없다
    expect(orderProgressDisplay('CANCELLED', 'UNPAID')).toMatchObject({
      label: '주문 취소',
      tone: 'muted',
    });
  });
});
