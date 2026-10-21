import { ApiError, toErrorResponse } from '../common/api-error';
import {
  assertQuoteCanBePurchased,
  expectedDueDate,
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
