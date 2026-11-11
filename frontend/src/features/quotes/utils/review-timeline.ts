import { quoteStatusDisplay } from '@/components/status/status-display';
import type { QuoteSheet } from '../api/quote-sheet-api';

/** 06 진행 타임라인 한 단계. at이 없으면 시각 없이 이름만 보인다 */
export type ReviewStep = {
  key: 'received' | 'interpreted' | 'checked' | 'review' | 'reply';
  label: string;
  at: string | null;
  /** done: 지난 단계, current: 지금 단계(반려면 반려), upcoming: 아직 오지 않은 단계 */
  state: 'done' | 'current' | 'upcoming';
};

/**
 * 06 검토 중 · 06-2 반려의 진행 타임라인 (GET /quotes/{quoteNo}의 timeline, docs/api.md 5장).
 * 파일 접수 · AI 해석 · 제작 가능 여부 검사 · 운영자 확인 · 회신 다섯 단계이고, 반려되면 마지막 단계가 견적 상태 이름('견적 불가')이다.
 * AI 해석을 쓰지 않았거나(interpretedAt null) 값이 없는 단계는 시각 없이 둔다.
 * 반려 시각은 rejection.rejectedAt을 먼저 쓰고, 사유가 없어 rejection이 null이면 timeline.repliedAt을 쓴다
 */
export function reviewTimeline(
  quote: Pick<QuoteSheet, 'status' | 'timeline' | 'rejection'>,
): ReviewStep[] {
  const { timeline } = quote;
  const rejected = quote.status === 'REJECTED';
  return [
    {
      key: 'received',
      label: '파일 접수',
      at: timeline.receivedAt,
      state: 'done',
    },
    {
      key: 'interpreted',
      label: 'AI 해석',
      at: timeline.interpretedAt,
      state: 'done',
    },
    {
      key: 'checked',
      label: '제작 가능 여부 검사',
      at: timeline.dfmCheckedAt,
      state: 'done',
    },
    {
      key: 'review',
      label: '운영자 확인',
      at: timeline.reviewRequestedAt,
      state: rejected ? 'done' : 'current',
    },
    {
      key: 'reply',
      label: rejected ? quoteStatusDisplay('REJECTED').label : '회신',
      at: rejected ? replyAt(quote) : null,
      state: rejected ? 'current' : 'upcoming',
    },
  ];
}

/** 06-2 회신(반려) 시각. 응답에 없으면 null */
export function replyAt(
  quote: Pick<QuoteSheet, 'timeline' | 'rejection'>,
): string | null {
  return quote.rejection?.rejectedAt ?? quote.timeline.repliedAt;
}
