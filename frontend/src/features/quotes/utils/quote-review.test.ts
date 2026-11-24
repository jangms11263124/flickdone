import { describe, expect, it } from 'vitest';
import { expectedReply, reviewDfm, reviewTargetNos } from './quote-review';
import { dfmCheck, quoteSheetFixture, sheetItem } from './test-quote-sheet';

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

    expect([...reviewTargetNos(quote)].sort((a, b) => a - b)).toEqual([2, 3]);
  });

  it('빈 배열이거나 review가 없으면 품목을 고르지 않는다 (견적 전체가 검토 대상)', () => {
    const items = [sheetItem(1), sheetItem(2)];

    expect(reviewTargetNos({ items, review: review([]) }).size).toBe(0);
    expect(reviewTargetNos({ items, review: null }).size).toBe(0);
  });
});

describe('expectedReply', () => {
  const at = '2026-10-21T09:00:00Z';
  const now = (iso: string) => Date.parse(iso);

  it('시각 전이면 KST 시각까지로 보인다', () => {
    expect(expectedReply(review([], at), now('2026-10-21T08:59:59Z'))).toEqual({
      late: false,
      text: '10월 21일 (수) 18:00까지',
    });
  });

  it('지났으면(같은 시각 포함) 지난 시각 대신 늦어진다고 알린다', () => {
    for (const iso of ['2026-10-21T09:00:00Z', '2026-11-11T00:00:00Z']) {
      expect(expectedReply(review([], at), now(iso))).toEqual({
        late: true,
        text: '예상보다 늦어지고 있어요.',
      });
    }
  });

  it('시점이 없거나 읽을 수 없으면 null', () => {
    expect(expectedReply(review([]))).toBeNull();
    expect(expectedReply(review([], 'not-a-date'))).toBeNull();
    expect(expectedReply(null)).toBeNull();
  });
});

describe('reviewDfm', () => {
  const wall = dfmCheck({ ruleCode: 'MIN_WALL', verdict: 'FAIL' });
  const overhang = dfmCheck({ ruleCode: 'OVERHANG', verdict: 'WARN' });
  const cavity = dfmCheck({ ruleCode: 'ENCLOSED_CAVITY', verdict: 'WARN' });
  const pass = dfmCheck({ ruleCode: 'BUILD_VOLUME', verdict: 'PASS' });

  it('걸린 규칙만 제작 어려움 먼저, 같은 판정은 응답 순서대로 두고 응답은 바꾸지 않는다', () => {
    const checks = [cavity, pass, wall, overhang];
    expect(reviewDfm({ verdict: 'FAIL', checks })).toEqual({
      issues: [wall, cavity, overhang],
      note: null,
    });
    expect(checks).toEqual([cavity, pass, wall, overhang]);
  });

  it('경고만 있으면 경고를 펼치고 따로 보일 줄은 없다', () => {
    expect(reviewDfm({ verdict: 'WARN', checks: [pass, overhang] })).toEqual({
      issues: [overhang],
      note: null,
    });
  });

  it('모두 통과면 보일 것이 없다 (다른 사유로 검토 대상인 품목)', () => {
    expect(reviewDfm({ verdict: 'PASS', checks: [pass] })).toEqual({
      issues: [],
      note: null,
    });
  });

  it('판정이 없고 걸린 규칙도 없으면 자동 검사를 못 했다고 한 줄로 알린다', () => {
    expect(reviewDfm({ verdict: null, checks: [] }).note).toBe(
      '자동으로 검사하지 못했어요.',
    );
    expect(reviewDfm({ verdict: null, checks: [pass] }).note).toBe(
      '자동으로 검사하지 못했어요.',
    );
    // 일부 규칙만 잰 채 걸린 규칙이 있으면 그 규칙을 펼친다
    expect(reviewDfm({ verdict: null, checks: [overhang] })).toEqual({
      issues: [overhang],
      note: null,
    });
  });

  it('판정이 제작 어려움인데 그 규칙이 없으면 문제 없음이 아니라 제작이 어렵다고 알린다', () => {
    expect(reviewDfm({ verdict: 'FAIL', checks: [] })).toEqual({
      issues: [],
      note: '제작이 어려운 부분이 있어요.',
    });
    expect(reviewDfm({ verdict: 'FAIL', checks: [overhang] })).toEqual({
      issues: [overhang],
      note: '제작이 어려운 부분이 있어요.',
    });
  });
});
