import { describe, expect, it } from 'vitest';
import {
  isResumableQuote,
  missingTotalLabel,
  quoteListAction,
  quoteListPath,
  quoteValidity,
  recentExpiryText,
  recentQuoteNote,
  revisionShortLabel,
  shownQuoteStatus,
} from './quote-list';

// 2026-10-22 10:00 (KST)
const NOW = Date.parse('2026-10-22T01:00:00Z');

describe('shownQuoteStatus', () => {
  it('기한이 지난 QUOTED는 만료로 보인다. 나머지는 받은 상태 그대로', () => {
    expect(
      shownQuoteStatus(
        { status: 'QUOTED', expiresAt: '2026-10-22T00:59:00Z' },
        NOW,
      ),
    ).toBe('EXPIRED');
    expect(
      shownQuoteStatus(
        { status: 'QUOTED', expiresAt: '2026-10-22T01:01:00Z' },
        NOW,
      ),
    ).toBe('QUOTED');
    expect(
      shownQuoteStatus(
        { status: 'ACCEPTED', expiresAt: '2026-10-01T00:00:00Z' },
        NOW,
      ),
    ).toBe('ACCEPTED');
    expect(shownQuoteStatus({ status: 'QUOTED', expiresAt: null }, NOW)).toBe(
      'QUOTED',
    );
  });
});

describe('quoteListPath · quoteListAction', () => {
  it('DRAFT는 제작 조건(02)으로 이어 하고, 나머지는 견적서(05 · 06)로', () => {
    expect(quoteListPath('Q-1', 'DRAFT')).toBe('/quotes/Q-1/edit');
    expect(quoteListPath('Q/1', 'QUOTED')).toBe('/quotes/Q%2F1');
  });

  it('견적 도착은 주문하기(05-3 주문 확정, 주 버튼), 작성 중은 이어 하기', () => {
    expect(quoteListAction('Q-1', 'QUOTED')).toEqual({
      label: '주문하기',
      href: '/quotes/Q-1/order',
      primary: true,
    });
    expect(quoteListAction('Q-1', 'DRAFT')).toEqual({
      label: '이어 하기',
      href: '/quotes/Q-1/edit',
      primary: false,
    });
  });

  it('할 일이 없는 견적(검토 중 · 주문됨 · 반려 · 만료)은 버튼이 없다', () => {
    for (const status of [
      'IN_REVIEW',
      'ACCEPTED',
      'REJECTED',
      'EXPIRED',
    ] as const) {
      expect(quoteListAction('Q-1', status)).toBeNull();
    }
  });
});

describe('revisionShortLabel · missingTotalLabel', () => {
  it('차수는 2번째처럼, 아직 받지 않은 견적은 없음', () => {
    expect(revisionShortLabel(2)).toBe('2번째');
    expect(revisionShortLabel(null)).toBeNull();
  });

  it('금액이 없을 때 검토 중만 검토 후 확정', () => {
    expect(missingTotalLabel('IN_REVIEW')).toBe('검토 후 확정');
    expect(missingTotalLabel('DRAFT')).toBeNull();
    expect(missingTotalLabel('REJECTED')).toBeNull();
  });
});

describe('quoteValidity', () => {
  it('견적 도착은 남은 날(한국 날짜 기준). 4일 이상은 글자만', () => {
    // 2026-10-26 14:30 KST → 4일 남음
    expect(quoteValidity('QUOTED', '2026-10-26T05:30:00Z', NOW)).toEqual({
      text: '4일 남음',
      daysLeft: 4,
      date: '2026-10-26',
      soon: false,
      ended: false,
    });
  });

  it('3일 이하면 곧 끝남(노랑), 오늘이면 오늘까지', () => {
    expect(quoteValidity('QUOTED', '2026-10-25T05:30:00Z', NOW)).toMatchObject({
      text: '3일 남음',
      soon: true,
    });
    // 2026-10-23 00:30 KST: 15시간 뒤지만 한국 날짜로는 내일
    expect(quoteValidity('QUOTED', '2026-10-22T15:30:00Z', NOW)).toMatchObject({
      text: '1일 남음',
      date: '2026-10-23',
      soon: true,
    });
    expect(quoteValidity('QUOTED', '2026-10-22T14:00:00Z', NOW)).toMatchObject({
      text: '오늘까지',
      daysLeft: 0,
      soon: true,
    });
  });

  it('만료는 만료일을 흐린 글자로', () => {
    expect(quoteValidity('EXPIRED', '2026-10-15T05:30:00Z', NOW)).toEqual({
      text: '2026-10-15',
      daysLeft: null,
      date: '2026-10-15',
      soon: false,
      ended: true,
    });
  });

  it('작성 중 · 검토 중 · 주문됨 · 반려이거나 유효기간이 없거나 읽을 수 없으면 null', () => {
    expect(quoteValidity('IN_REVIEW', '2026-11-03T05:30:00Z', NOW)).toBeNull();
    expect(quoteValidity('ACCEPTED', '2026-11-03T05:30:00Z', NOW)).toBeNull();
    expect(quoteValidity('REJECTED', '2026-11-03T05:30:00Z', NOW)).toBeNull();
    expect(quoteValidity('DRAFT', null, NOW)).toBeNull();
    expect(quoteValidity('QUOTED', null, NOW)).toBeNull();
    expect(quoteValidity('QUOTED', '곧', NOW)).toBeNull();
  });
});

describe('recentQuoteNote · recentExpiryText', () => {
  it('상태별 둘째 줄 (와이어프레임 02 다시 온 고객). 견적 도착은 유효기간만 보여 null', () => {
    const quote = { itemsCount: 3 };
    expect(recentQuoteNote('QUOTED', quote)).toBeNull();
    expect(recentQuoteNote('IN_REVIEW', quote)).toBe(
      '운영자가 확인하고 있어요',
    );
    expect(recentQuoteNote('DRAFT', quote)).toBe(
      '제작 조건 입력 중 · 품목 3개',
    );
    expect(recentQuoteNote('ACCEPTED', quote)).toBeNull();
  });

  it('유효기간은 무엇이 남았는지 함께: 3일 후 만료 · 오늘 만료, 끝났으면 null', () => {
    expect(recentExpiryText({ daysLeft: 3 })).toBe('3일 후 만료');
    expect(recentExpiryText({ daysLeft: 0 })).toBe('오늘 만료');
    expect(recentExpiryText({ daysLeft: null })).toBeNull();
  });
});

describe('isResumableQuote', () => {
  it('작성 중 · 검토 중 · 견적 도착만 이어 할 견적', () => {
    const statuses = [
      'DRAFT',
      'IN_REVIEW',
      'QUOTED',
      'ACCEPTED',
      'REJECTED',
      'EXPIRED',
    ] as const;
    expect(statuses.filter(isResumableQuote)).toEqual([
      'DRAFT',
      'IN_REVIEW',
      'QUOTED',
    ]);
  });
});
