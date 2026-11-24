import { reviewReplyAt } from './business-time';

describe('검토 회신 영업시간', () => {
  it.each([
    ['2026-10-23T17:00:00+09:00', 2, [], '2026-10-26T10:00:00+09:00'],
    ['2026-10-23T18:00:00+09:00', 1, [], '2026-10-26T10:00:00+09:00'],
    ['2026-10-26T08:00:00+09:00', 1, [], '2026-10-26T10:00:00+09:00'],
    ['2026-10-26T12:00:00+09:00', 2, [], '2026-10-26T14:00:00+09:00'],
    [
      '2026-10-23T17:30:00+09:00',
      1,
      ['2026-10-26'],
      '2026-10-27T09:30:00+09:00',
    ],
  ] as const)('%s + %s시간', (start, hours, holidays, end) => {
    expect(reviewReplyAt(new Date(start), hours, holidays)).toEqual(
      new Date(end),
    );
  });
  it('영업시간 설정을 적용한다', () => {
    expect(
      reviewReplyAt(new Date('2026-10-26T17:30:00+09:00'), 1, [], 10, 17),
    ).toEqual(new Date('2026-10-27T11:00:00+09:00'));
  });
  it.each([0, -1, Infinity, Number.NaN])(
    '잘못된 시간 %s는 거절한다',
    (hours) => {
      expect(() => reviewReplyAt(new Date(), hours, [])).toThrow();
    },
  );
});
