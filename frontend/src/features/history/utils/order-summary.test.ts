import { describe, expect, it } from 'vitest';
import {
  itemsSummary,
  orderDue,
  orderItemsSummary,
  orderPaymentDue,
} from './order-summary';

describe('orderItemsSummary', () => {
  it('첫 파일 이름 외 N건만 쓰고 수량 합계는 붙이지 않는다 (QA 114)', () => {
    expect(
      orderItemsSummary({ firstFileName: 'bracket_v3.stl', itemsCount: 3 }),
    ).toEqual({ fileName: 'bracket_v3.stl', rest: ' 외 2건' });
  });

  it('품목이 하나면 파일 이름만', () => {
    expect(
      orderItemsSummary({ firstFileName: 'gear.stl', itemsCount: 1 }),
    ).toEqual({ fileName: 'gear.stl', rest: '' });
  });

  it('파일 이름이 없으면 품목 수로', () => {
    expect(orderItemsSummary({ firstFileName: null, itemsCount: 2 })).toEqual({
      fileName: null,
      rest: '품목 2건',
    });
  });

  it('건수가 빠져 오면 그 부분만 빼고 깨지지 않는다', () => {
    const missing = undefined as unknown as number;
    expect(
      orderItemsSummary({ firstFileName: 'gear.stl', itemsCount: missing }),
    ).toEqual({ fileName: 'gear.stl', rest: '' });
    expect(
      orderItemsSummary({ firstFileName: null, itemsCount: missing }),
    ).toEqual({ fileName: null, rest: '품목' });
  });
});

describe('itemsSummary (견적 탭)', () => {
  it('여러 파일이면 첫 파일 이름 외 N건 (QA 113)', () => {
    expect(itemsSummary('phone_stand_v2.stl', 3)).toEqual({
      fileName: 'phone_stand_v2.stl',
      rest: ' 외 2건',
    });
  });
});

describe('orderDue', () => {
  it('출고했으면 출고일(한국 날짜), 아니면 예상 납기, 둘 다 없으면 null', () => {
    expect(
      orderDue({ expectedDueDate: null, shippedAt: '2026-11-06T16:00:00Z' }),
    ).toEqual({ kind: 'shipped', date: '2026-11-07' });
    expect(
      orderDue({ expectedDueDate: '2026-11-17', shippedAt: null }),
    ).toEqual({ kind: 'expected', date: '2026-11-17' });
    expect(orderDue({ expectedDueDate: null, shippedAt: null })).toBeNull();
  });
});

describe('orderPaymentDue', () => {
  const unpaid = { status: 'RECEIVED', paymentStatus: 'UNPAID' } as const;

  it('입금 대기 주문은 기한 날짜와 지남 여부', () => {
    expect(
      orderPaymentDue({
        ...unpaid,
        paymentDueDate: '2026-11-13',
        paymentOverdue: false,
      }),
    ).toEqual({ date: '11월 13일', overdue: false });
    expect(
      orderPaymentDue({
        ...unpaid,
        paymentDueDate: '2026-11-10',
        paymentOverdue: true,
      }),
    ).toEqual({ date: '11월 10일', overdue: true });
  });

  it('입금했거나 끝난 주문, 기한이 없거나 날짜가 아니면 null', () => {
    expect(
      orderPaymentDue({
        status: 'PRINTING',
        paymentStatus: 'PAID',
        paymentDueDate: '2026-11-13',
      }),
    ).toBeNull();
    expect(
      orderPaymentDue({
        status: 'CANCELLED',
        paymentStatus: 'UNPAID',
        paymentDueDate: '2026-11-13',
        paymentOverdue: false,
      }),
    ).toBeNull();
    expect(orderPaymentDue(unpaid)).toBeNull();
    expect(orderPaymentDue({ ...unpaid, paymentDueDate: '11/13' })).toBeNull();
  });
});
