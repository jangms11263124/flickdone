import { ApiError, toErrorResponse } from '../common/api-error';
import {
  assertQuoteCanBePurchased,
  expectedDueDate,
  paymentDueDate,
} from './order-creation.service';

describe('주문 계약의 정확한 시각·영업일 경계', () => {
  const now = new Date('2026-10-20T15:00:00.000Z'); // KST 10/21 00:00

  it.each([
    { offset: -1, blocked: true },
    { offset: 0, blocked: true },
    { offset: 1, blocked: false },
  ])('만료 시각과 현재 시각의 차이 $offset ms', ({ offset, blocked }) => {
    const run = () =>
      assertQuoteCanBePurchased(
        {
          status: 'QUOTED',
          expiresAt: new Date(now.getTime() + offset),
          currentRevisionNo: 1,
        },
        1,
        now,
      );
    if (blocked) {
      try {
        run();
        throw new Error('만료 거절 누락');
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ApiError);
        expect(toErrorResponse(e).body).toMatchObject({
          error: { code: 'QUOTE_EXPIRED' },
        });
      }
    } else expect(run).not.toThrow();
  });

  it('타임존 표현이 달라도 같은 만료 순간이면 거절', () => {
    expect(() =>
      assertQuoteCanBePurchased(
        {
          status: 'QUOTED',
          expiresAt: new Date('2026-10-21T00:00:00+09:00'),
          currentRevisionNo: 1,
        },
        1,
        now,
      ),
    ).toThrow(ApiError);
  });

  it.each(['EXPIRED', 'DRAFT', 'IN_REVIEW', 'ACCEPTED', 'REJECTED'] as const)(
    '%s의 만료·리비전 우선순위',
    (status) => {
      try {
        assertQuoteCanBePurchased(
          {
            status,
            expiresAt: new Date(now.getTime() - 1),
            currentRevisionNo: 2,
          },
          1,
          now,
        );
        throw new Error('상태 거절 누락');
      } catch (e: unknown) {
        expect(toErrorResponse(e).body).toMatchObject({
          error: {
            code:
              status === 'EXPIRED' ? 'QUOTE_EXPIRED' : 'QUOTE_NOT_PURCHASABLE',
          },
        });
      }
    },
  );

  it('만료 전 최신 리비전 불일치는 별도 오류', () => {
    try {
      assertQuoteCanBePurchased(
        {
          status: 'QUOTED',
          expiresAt: new Date(now.getTime() + 1),
          currentRevisionNo: 2,
        },
        1,
        now,
      );
      throw new Error('버전 거절 누락');
    } catch (e: unknown) {
      expect(toErrorResponse(e).body).toMatchObject({
        error: { code: 'QUOTE_REVISION_CHANGED' },
      });
    }
  });

  it.each([
    {
      name: '금요일 다음 1영업일은 월요일',
      start: '2026-10-23',
      days: 1,
      holidays: [],
      expected: '2026-10-26',
    },
    {
      name: '월요일이 휴일이면 화요일',
      start: '2026-10-23',
      days: 1,
      holidays: ['2026-10-26'],
      expected: '2026-10-27',
    },
    {
      name: '주말과 중복되는 휴일은 두 번 제외하지 않음',
      start: '2026-10-23',
      days: 1,
      holidays: ['2026-10-25'],
      expected: '2026-10-26',
    },
    {
      name: '같은 휴일이 중복되어도 동일',
      start: '2026-10-23',
      days: 1,
      holidays: ['2026-10-26', '2026-10-26'],
      expected: '2026-10-27',
    },
    {
      name: '견적 당일을 제외하고 5영업일',
      start: '2026-10-23',
      days: 5,
      holidays: [],
      expected: '2026-10-30',
    },
    {
      name: '연도 경계를 넘어 계산',
      start: '2026-12-31',
      days: 1,
      holidays: ['2027-01-01'],
      expected: '2027-01-04',
    },
  ])('$name', ({ start, days, holidays, expected }) => {
    expect(expectedDueDate(start, days, holidays)).toBe(expected);
  });
});

describe('입금 기한 = 주문일(KST) 다음 영업일부터 3영업일째', () => {
  // DESIGN_DEFAULTS.holidays 중 이 시험에 걸리는 날
  const holidays = [
    '2026-10-03',
    '2026-10-05',
    '2026-10-09',
    '2026-12-25',
    '2027-02-06',
    '2027-02-07',
    '2027-02-08',
    '2027-02-09',
  ];

  it.each([
    {
      name: '수요일 주문은 주말을 건너 다음 주 월요일',
      ordered: '2026-11-11',
      due: '2026-11-16',
    },
    {
      name: '금요일 주문은 주말을 빼고 수요일',
      ordered: '2026-11-13',
      due: '2026-11-18',
    },
    {
      name: '토요일 주문도 월요일부터 센다',
      ordered: '2026-11-14',
      due: '2026-11-18',
    },
    { name: '공휴일 하루를 뺀다', ordered: '2026-12-24', due: '2026-12-30' },
    {
      name: '주말에 이어진 대체공휴일까지 뺀다',
      ordered: '2026-10-02',
      due: '2026-10-08',
    },
    {
      name: '공휴일에 주문해도 다음 영업일부터 센다',
      ordered: '2026-10-09',
      due: '2026-10-14',
    },
    {
      name: '주말에 걸친 설 연휴를 모두 뺀다',
      ordered: '2027-02-05',
      due: '2027-02-12',
    },
  ])('$name', ({ ordered, due }) => {
    expect(paymentDueDate(ordered, holidays)).toBe(due);
  });

  it('달력이 없으면(빈 목록) 주말만 뺀다', () => {
    expect(paymentDueDate('2026-12-24', [])).toBe('2026-12-29');
  });
});
