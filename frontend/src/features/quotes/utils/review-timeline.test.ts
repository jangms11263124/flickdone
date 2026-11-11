import { describe, expect, it } from 'vitest';
import { replyAt, reviewTimeline } from './review-timeline';
import { quoteSheetFixture } from './test-quote-sheet';

const TIMELINE = {
  receivedAt: '2026-10-20T01:58:00Z',
  interpretedAt: '2026-10-20T01:59:00Z',
  dfmCheckedAt: '2026-10-20T02:01:00Z',
  reviewRequestedAt: '2026-10-20T02:01:00Z',
  repliedAt: null,
};

describe('reviewTimeline', () => {
  it('검토 중이면 운영자 확인이 지금 단계이고 회신은 시각 없이 아직 오지 않은 단계다', () => {
    const steps = reviewTimeline(
      quoteSheetFixture({ status: 'IN_REVIEW', timeline: TIMELINE }),
    );

    expect(steps.map(({ label, at, state }) => [label, at, state])).toEqual([
      ['파일 접수', TIMELINE.receivedAt, 'done'],
      ['AI 해석', TIMELINE.interpretedAt, 'done'],
      ['제작 가능 여부 검사', TIMELINE.dfmCheckedAt, 'done'],
      ['운영자 확인', TIMELINE.reviewRequestedAt, 'current'],
      ['회신', null, 'upcoming'],
    ]);
  });

  it('AI 해석을 쓰지 않았으면 그 단계는 시각 없이 둔다', () => {
    const steps = reviewTimeline(
      quoteSheetFixture({
        status: 'IN_REVIEW',
        timeline: { ...TIMELINE, interpretedAt: null },
      }),
    );

    expect(steps[1]).toEqual({
      key: 'interpreted',
      label: 'AI 해석',
      at: null,
      state: 'done',
    });
  });

  it('반려되면 마지막 단계가 견적 불가(반려 시각)를 단 지금 단계다', () => {
    const steps = reviewTimeline(
      quoteSheetFixture({
        status: 'REJECTED',
        timeline: { ...TIMELINE, repliedAt: '2026-10-21T06:40:00Z' },
        rejection: { reason: '사유', rejectedAt: '2026-10-21T06:40:00Z' },
      }),
    );

    expect(steps.map((step) => step.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'current',
    ]);
    expect(steps[4]).toMatchObject({
      label: '견적 불가',
      at: '2026-10-21T06:40:00Z',
    });
  });
});

describe('replyAt', () => {
  it('반려 시각을 먼저 쓰고, 사유가 없어 rejection이 null이면 진행 시각의 회신을 쓴다', () => {
    expect(
      replyAt({
        rejection: { reason: '사유', rejectedAt: '2026-10-21T06:40:00Z' },
        timeline: { ...TIMELINE, repliedAt: '2026-10-21T06:41:00Z' },
      }),
    ).toBe('2026-10-21T06:40:00Z');
    expect(
      replyAt({
        rejection: null,
        timeline: { ...TIMELINE, repliedAt: '2026-10-21T06:41:00Z' },
      }),
    ).toBe('2026-10-21T06:41:00Z');
    expect(replyAt({ rejection: null, timeline: TIMELINE })).toBeNull();
  });
});
