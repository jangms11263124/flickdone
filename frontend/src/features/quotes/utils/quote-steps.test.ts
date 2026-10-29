import { describe, expect, it } from 'vitest';
import { quoteStepStates, quoteStepSummary } from './quote-steps';

describe('quoteStepStates', () => {
  it('현재 단계 앞은 지난 단계, 뒤는 남은 단계', () => {
    expect(quoteStepStates('upload')).toEqual([
      'current',
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
    expect(quoteStepStates('review')).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
    ]);
    expect(quoteStepStates('order')).toEqual([
      'done',
      'done',
      'done',
      'current',
    ]);
  });
});

describe('quoteStepSummary', () => {
  it('휴대폰 한 줄: 현재 단계 · n / 4 · 다음 단계', () => {
    expect(quoteStepSummary('conditions')).toEqual({
      label: '제작 조건',
      position: '2 / 4',
      next: '견적 확인',
    });
  });

  it('마지막 단계는 다음이 없다', () => {
    expect(quoteStepSummary('order')).toEqual({
      label: '주문 확정',
      position: '4 / 4',
      next: null,
    });
  });
});
