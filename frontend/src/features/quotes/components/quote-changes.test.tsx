// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expectNoAxeViolations } from '@/lib/test-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { quoteSheetFixture } from '../utils/test-quote-sheet';
import * as api from '../api/quote-sheet-api';
import { QuoteChanges } from './quote-changes';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const current = {
  ...quoteSheetFixture(),
  current: true,
  createdByType: 'OPERATOR' as const,
  createdAt: '2026-11-12T01:00:00Z',
  changeReason: '수량 조정',
};
describe('QuoteChanges', () => {
  it('운영자 수정 사유와 이전 견적 대비 변경 부분을 강조한다', async () => {
    const previous = structuredClone(current);
    previous.revisionNo = 1;
    previous.items[0].options.quantity = 1;
    vi.spyOn(api, 'fetchQuoteRevision')
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(previous);
    render(<QuoteChanges quote={quoteSheetFixture()} names={null} />);
    expect(
      await screen.findByRole('region', { name: '운영자가 바꾼 내용' }),
    ).toBeTruthy();
    expect(screen.getByText('조정 사유 · 수량 조정')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '변경 전' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '1개' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '변경 후' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '10개' })).toBeTruthy();
    expect(screen.getAllByText('품목 01')).toHaveLength(1);
    await expectNoAxeViolations();
  });
  it('이전 차수 조회 실패를 알리고 다시 불러오면 복구한다', async () => {
    const previous = structuredClone(current);
    previous.revisionNo = 1;
    const load = vi
      .spyOn(api, 'fetchQuoteRevision')
      .mockResolvedValueOnce(current)
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(previous);
    render(<QuoteChanges quote={quoteSheetFixture()} names={null} />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '불러오지 못했어요',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await screen.findByText('조정 사유 · 수량 조정');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(load).toHaveBeenCalledTimes(4);
  });
  it('고객이 수정한 차수에는 운영자 변경 안내를 표시하지 않는다', async () => {
    const load = vi
      .spyOn(api, 'fetchQuoteRevision')
      .mockResolvedValue({ ...current, createdByType: 'CUSTOMER' });
    render(<QuoteChanges quote={quoteSheetFixture()} names={null} />);
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    expect(
      screen.queryByRole('region', { name: '운영자가 바꾼 내용' }),
    ).toBeNull();
  });
});
