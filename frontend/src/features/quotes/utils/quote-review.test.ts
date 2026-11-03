import { describe, expect, it } from 'vitest';
import { expectedReplyText, reviewTargetNos } from './quote-review';
import { quoteSheetFixture, sheetItem } from './test-quote-sheet';

const review = (
  reviewItemNos: number[],
  expectedReplyAt: string | null = null,
) => ({
  message: '운영자가 확인 중입니다.',
  expectedReplyAt,
  reviewItemNos,
});

describe('reviewTargetNos', () => {
  it('reviewItemNos 중 견적에 있는 품목 번호만 고른다', () => {
    const quote = quoteSheetFixture({
      status: 'IN_REVIEW',
      items: [sheetItem(1), sheetItem(2), sheetItem(3)],
      review: review([3, 9, 2]),
    });

    expect([...reviewTargetNos(quote)].sort()).toEqual([2, 3]);
  });

  it('빈 배열이거나 review가 없으면 품목을 고르지 않는다 (견적 전체가 검토 대상)', () => {
    const items = [sheetItem(1), sheetItem(2)];

    expect(reviewTargetNos({ items, review: review([]) }).size).toBe(0);
    expect(reviewTargetNos({ items, review: null }).size).toBe(0);
  });
});

describe('expectedReplyText', () => {
  it('예상 회신 시점을 KST 시각으로 보인다', () => {
    expect(expectedReplyText(review([], '2026-10-21T09:00:00Z'))).toBe(
      '2026-10-21 18:00까지',
    );
  });

  it('시점이 없으면 null', () => {
    expect(expectedReplyText(review([]))).toBeNull();
    expect(expectedReplyText(null)).toBeNull();
  });
});
