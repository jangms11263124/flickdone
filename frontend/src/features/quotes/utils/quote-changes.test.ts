import { describe, expect, it } from 'vitest';
import type { QuoteRevision } from '../api/quote-sheet-api';
import { quoteSheetFixture } from './test-quote-sheet';
import { quoteChanges } from './quote-changes';

const revision = (revisionNo: number): QuoteRevision => ({
  ...quoteSheetFixture(),
  revisionNo,
  current: revisionNo === 2,
  createdByType: 'OPERATOR',
  createdAt: '2026-11-12T01:00:00Z',
  changeReason: '재질과 수량 조정',
});
describe('운영자 견적 변경 비교', () => {
  it('수량·금액·납기 중 바뀐 값의 전후만 표시한다', () => {
    const previous = revision(1);
    const current = structuredClone(previous);
    current.items[0].options.quantity = 3;
    current.summary.totalWithVat = 33000;
    current.summary.expectedDueDate = '2026-11-20';
    const changes = quoteChanges(previous, current, null);
    expect(changes.map((row) => row.label)).toEqual([
      '품목 01 · 수량',
      '합계 (부가세 포함)',
      '예상 납기',
    ]);
    expect(changes[0]).toEqual({
      label: '품목 01 · 수량',
      before: '10개',
      after: '3개',
    });
  });
  it('같은 후처리의 순서만 바뀌면 변경으로 표시하지 않는다', () => {
    const previous = revision(1);
    const current = structuredClone(previous);
    previous.items[0].options.finishCodes = ['BASIC', 'SANDING'];
    current.items[0].options.finishCodes = ['SANDING', 'BASIC'];
    expect(quoteChanges(previous, current, null)).toEqual([]);
  });
  it('추가·삭제된 품목을 표시한다', () => {
    const previous = revision(1);
    const current = revision(2);
    current.items[0].itemNo = 2;
    expect(
      quoteChanges(previous, current, null).map((row) => row.after),
    ).toEqual(['part-1.stl 추가', '삭제']);
  });
});
