import { Clock } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import {
  dfmCheckDisplay,
  dfmVerdictDisplay,
  orderStatusDisplay,
  paymentStatusDisplay,
  quoteStatusDisplay,
  type OrderStatus,
  type PaymentStatus,
  type QuoteStatus,
} from './status-display';

describe('견적 상태', () => {
  it.each<[QuoteStatus, string, string]>([
    ['DRAFT', '작성 중', 'neutral'],
    ['IN_REVIEW', '검토 중', 'warning'],
    ['QUOTED', '견적 도착', 'info'],
    ['ACCEPTED', '주문됨', 'success'],
    ['REJECTED', '반려', 'danger'],
    ['EXPIRED', '만료', 'neutral'],
  ])('%s → %s (%s)', (status, label, tone) => {
    expect(quoteStatusDisplay(status)).toMatchObject({ label, tone });
  });

  it('검토 중은 경고 삼각형 대신 기다림(시계) 아이콘', () => {
    expect(quoteStatusDisplay('IN_REVIEW').icon).toBe(Clock);
  });
});

describe('주문 상태', () => {
  it.each<[OrderStatus, string, string]>([
    ['RECEIVED', '접수', 'neutral'],
    ['REVIEWING', '결제 · 파일 확인', 'warning'],
    ['QUEUED', '제작 대기', 'neutral'],
    ['PRINTING', '제작 중', 'info'],
    ['COMPLETED', '제작 완료', 'success'],
    ['SHIPPED', '출고', 'success'],
    ['CANCELLED', '취소', 'neutral'],
    ['REJECTED', '반려', 'danger'],
  ])('%s → %s (%s)', (status, label, tone) => {
    expect(orderStatusDisplay(status)).toMatchObject({ label, tone });
  });
});

describe('결제 상태', () => {
  it.each<[PaymentStatus, string, string]>([
    ['UNPAID', '결제 미확인', 'warning'],
    ['PAID', '결제 완료', 'success'],
    ['REFUND_REQUESTED', '환불 대기', 'warning'],
    ['REFUNDED', '환불 완료', 'neutral'],
  ])('%s → %s (%s)', (status, label, tone) => {
    expect(paymentStatusDisplay(status)).toMatchObject({ label, tone });
  });
});

it('명세에 없는 상태값은 코드 그대로 neutral로 보인다', () => {
  expect(quoteStatusDisplay('ARCHIVED' as QuoteStatus)).toEqual({
    label: 'ARCHIVED',
    tone: 'neutral',
  });
  expect(orderStatusDisplay('constructor' as OrderStatus)).toEqual({
    label: 'constructor',
    tone: 'neutral',
  });
  expect(dfmVerdictDisplay('ERROR' as 'FAIL')).toEqual({
    label: 'ERROR',
    tone: 'neutral',
  });
  expect(dfmCheckDisplay('toString' as 'FAIL').label).toBe('toString');
});

describe('DFM 품목 판정', () => {
  it('고객 화면은 한글, WARN에는 경고 규칙 수를 붙인다', () => {
    expect(dfmVerdictDisplay('PASS')).toEqual({
      label: '제작 가능',
      tone: 'success',
    });
    expect(dfmVerdictDisplay('WARN', { warnCount: 3 })).toEqual({
      label: '경고 3',
      tone: 'warning',
    });
    expect(dfmVerdictDisplay('WARN')).toMatchObject({ label: '경고' });
    expect(dfmVerdictDisplay('FAIL', { warnCount: 2 })).toEqual({
      label: '제작 어려움',
      tone: 'danger',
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

  it('판정이 없으면(검사 못 한 품목) 검사 전', () => {
    expect(dfmVerdictDisplay(null)).toEqual({
      label: '검사 전',
      tone: 'neutral',
    });
    expect(dfmVerdictDisplay(null, { audience: 'operator' }).label).toBe(
      '검사 전',
    );
  });
});

describe('DFM 규칙 판정', () => {
  it.each([
    ['PASS', '통과', 'PASS', 'success'],
    ['WARN', '경고', 'WARN', 'warning'],
    ['FAIL', '제작 어려움', 'FAIL', 'danger'],
  ] as const)(
    '%s → 고객 %s · 운영자 %s',
    (verdict, customer, operator, tone) => {
      expect(dfmCheckDisplay(verdict)).toEqual({ label: customer, tone });
      expect(dfmCheckDisplay(verdict, 'operator')).toEqual({
        label: operator,
        tone,
      });
    },
  );
});
