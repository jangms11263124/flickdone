import { describe, expect, it } from 'vitest';
import {
  parseReviewQuery,
  reviewQueueHref,
  reviewReasonLabel,
  selectedReviewTask,
} from './review-queue-url';

describe('검토 목록 주소', () => {
  it('기본 OPEN·1페이지·20건이며 잘못된 조건은 버린다', () => {
    expect(parseReviewQuery(new URLSearchParams())).toEqual({
      status: 'OPEN',
      page: 1,
      size: 20,
    });
    expect(
      parseReviewQuery(
        new URLSearchParams('status=ALL&reason=bad-code&page=1e3'),
      ),
    ).toEqual({ status: 'OPEN', page: 1, size: 20 });
    for (const page of ['-1', '0', '1.5', 'NaN', '1000000']) {
      expect(parseReviewQuery(new URLSearchParams({ page })).page).toBe(1);
    }
  });

  it('상태와 문자열 사유·페이지를 보존하고 알 수 없는 정상 형식의 사유도 허용한다', () => {
    const query = parseReviewQuery(
      new URLSearchParams('status=ADJUSTED&reason=NEW_REASON&page=2'),
    );
    expect(query).toEqual({
      status: 'ADJUSTED',
      reason: 'NEW_REASON',
      page: 2,
      size: 20,
    });
    expect(reviewQueueHref(query, 'task_123')).toBe(
      '/backoffice/ops/reviews?status=ADJUSTED&reason=NEW_REASON&page=2&taskId=task_123',
    );
    expect(reviewQueueHref({ ...query, page: 1 })).toBe(
      '/backoffice/ops/reviews?status=ADJUSTED&reason=NEW_REASON',
    );
    expect(reviewQueueHref(parseReviewQuery(new URLSearchParams()))).toBe(
      '/backoffice/ops/reviews',
    );
  });

  it('선택 ID는 비어 있거나 잘못된 형식이면 사용하지 않는다', () => {
    expect(
      selectedReviewTask(new URLSearchParams('taskId=sample-review-001')),
    ).toBe('sample-review-001');
    for (const taskId of ['', '../task', '<script>', 'x'.repeat(129)]) {
      expect(selectedReviewTask(new URLSearchParams({ taskId }))).toBeNull();
    }
  });

  it('정의되지 않은 사유와 객체의 기본 속성명도 코드 그대로 보인다', () => {
    expect(reviewReasonLabel('HIGH_AMOUNT')).toBe('고액 견적');
    expect(reviewReasonLabel('MIN_WALL_UNCERTAIN')).toBe('벽 두께 판정 불확실');
    expect(reviewReasonLabel('COMPLEX_MODEL')).toBe('복잡한 모델(측정 상한)');
    expect(reviewReasonLabel('MANUAL_PRICE_CHANGE')).toBe(
      '수동 단가 옵션 변경',
    );
    expect(reviewReasonLabel('NEW_REASON')).toBe('NEW_REASON');
    expect(reviewReasonLabel('constructor')).toBe('constructor');
  });
});
