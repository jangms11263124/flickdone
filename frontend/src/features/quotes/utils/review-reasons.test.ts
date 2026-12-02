import { describe, expect, it } from 'vitest';
import {
  REVIEW_FALLBACK_TAG,
  reviewReasonTag,
  reviewReasonsFromDetails,
  reviewTags,
  wonLabel,
  type ReviewReason,
} from './review-reasons';

const reason = (
  code: ReviewReason['code'],
  more: Partial<ReviewReason> = {},
): ReviewReason => ({
  code,
  itemNo: null,
  ruleCode: null,
  threshold: null,
  limitKrw: null,
  ...more,
});

describe('reviewReasonTag (2026-11-19 사유 태그)', () => {
  it('사유마다 고객이 알아듣는 태그 문구', () => {
    expect(
      [
        reason('DFM_FAIL', { ruleCode: 'MIN_WALL', threshold: 0.4 }),
        reason('DFM_FAIL', { ruleCode: 'MIN_WALL' }),
        reason('DFM_FAIL', { ruleCode: 'BUILD_VOLUME' }),
        reason('DFM_FAIL', { ruleCode: 'MESH_ERROR' }),
        reason('DFM_FAIL'),
        reason('MIN_WALL_UNCERTAIN'),
        reason('ANALYSIS_FAILED'),
        reason('COMPLEX_MODEL'),
        reason('QUANTITY_LIMIT'),
        reason('DUE_DATE_TOO_SHORT'),
        reason('HIGH_AMOUNT', { limitKrw: 3_000_000 }),
        reason('OTHER'),
      ].map(reviewReasonTag),
    ).toEqual([
      '두께가 0.4mm보다 얇아요',
      '벽이 너무 얇은 곳이 있어요',
      '출력하기엔 너무 커요',
      '면이 겹치거나 끊긴 곳이 있어요',
      '제작이 어려운 부분이 있어요',
      '벽 두께를 정확히 재지 못했어요',
      '파일을 자동으로 검사하지 못했어요',
      '모델이 복잡하여 운영자 검토가 필요해요',
      '한 번에 만들기엔 양이 많아요',
      '희망일이 예상 납기보다 빨라요',
      '부가세 전 300만 원 이상이라 검토가 필요해요',
      '운영자가 확인할 내용이 있어요',
    ]);
  });

  it('운영자가 정한 금액은 태그가 아니라 안내라 null', () => {
    expect(reviewReasonTag(reason('MANUAL_PRICE_CHANGE'))).toBeNull();
  });

  it('기준 금액은 만 원 단위면 만 원으로 줄인다', () => {
    expect(wonLabel(3_000_000)).toBe('300만 원');
    expect(wonLabel(10_000_000)).toBe('1,000만 원');
    expect(wonLabel(3_000_500)).toBe('3,000,500원');
  });
});

describe('reviewTags', () => {
  it('품목 번호 순으로 묶고 견적 전체 사유는 맨 뒤, 같은 묶음 안 같은 문구는 한 번만', () => {
    const tags = reviewTags([
      reason('DUE_DATE_TOO_SHORT'),
      reason('QUANTITY_LIMIT', { itemNo: 2 }),
      reason('DFM_FAIL', { itemNo: 1, ruleCode: 'MESH_ERROR' }),
      reason('DFM_FAIL', { itemNo: 1, ruleCode: 'MESH_ERROR' }),
      reason('QUANTITY_LIMIT', { itemNo: 1 }),
    ]);
    expect(tags.groups).toEqual([
      {
        itemNo: 1,
        tags: [
          '면이 겹치거나 끊긴 곳이 있어요',
          '한 번에 만들기엔 양이 많아요',
        ],
      },
      { itemNo: 2, tags: ['한 번에 만들기엔 양이 많아요'] },
      { itemNo: null, tags: ['희망일이 예상 납기보다 빨라요'] },
    ]);
    expect(tags.flat).toEqual([
      '면이 겹치거나 끊긴 곳이 있어요',
      '한 번에 만들기엔 양이 많아요',
      '희망일이 예상 납기보다 빨라요',
    ]);
    expect(tags.manualPrice).toBe(false);
  });

  it('사유를 받지 못했으면 운영자가 확인할 내용이 있다는 태그 하나', () => {
    for (const reasons of [null, undefined, []])
      expect(reviewTags(reasons).flat).toEqual([REVIEW_FALLBACK_TAG]);
  });

  it('운영자가 정한 금액만 있으면 태그 없이 안내만', () => {
    expect(reviewTags([reason('MANUAL_PRICE_CHANGE')])).toEqual({
      groups: [],
      flat: [],
      manualPrice: true,
    });
  });
});

describe('reviewReasonsFromDetails (409 details)', () => {
  it('모양을 확인해 꺼내고, 모르는 코드는 견적 전체 OTHER로 둔다', () => {
    expect(
      reviewReasonsFromDetails({
        reviewReasons: [
          {
            code: 'DFM_FAIL',
            itemNo: 1,
            ruleCode: 'MIN_WALL',
            threshold: 0.4,
            limitKrw: null,
          },
          { code: 'COMPLEX_MODEL', itemNo: 2 },
          { code: 'SOMETHING_NEW', itemNo: 3 },
          'garbage',
        ],
      }),
    ).toEqual([
      reason('DFM_FAIL', { itemNo: 1, ruleCode: 'MIN_WALL', threshold: 0.4 }),
      reason('COMPLEX_MODEL', { itemNo: 2 }),
      reason('OTHER'),
    ]);
  });

  it('사유 목록이 없으면 null', () => {
    expect(reviewReasonsFromDetails({ reviewItemNos: [1] })).toBeNull();
  });
});
