import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleReviewQueueSource as source } from './sample-review-queue';
import type { ReviewTaskQuery } from '../types';

const query: ReviewTaskQuery = { status: 'OPEN', page: 1, size: 20 };
const signal = () => new AbortController().signal;
async function response<T>(pending: Promise<T>) {
  await vi.runAllTimersAsync();
  return pending;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('명세 형태의 검토 샘플 응답', () => {
  it('OPEN 24건을 먼저 들어온 순으로 20건·4건으로 나누고 서로 중복되지 않는다', async () => {
    const first = await response(source.list(query, signal()));
    const second = await response(source.list({ ...query, page: 2 }, signal()));
    expect(first).toMatchObject({ page: 1, size: 20, total: 24 });
    expect(first.items).toHaveLength(20);
    expect(second.items).toHaveLength(4);
    const all = [...first.items, ...second.items];
    expect(new Set(all.map(({ taskId }) => taskId)).size).toBe(24);
    expect(all.every(({ status }) => status === 'OPEN')).toBe(true);
    expect(all.map(({ createdAt }) => createdAt)).toEqual(
      all.map(({ createdAt }) => createdAt).sort(),
    );
  });

  it('상태와 사유를 함께 거른 뒤 페이지를 나누고 전체 수를 반환한다', async () => {
    const filtered = await response(
      source.list(
        { ...query, status: 'APPROVED', reason: 'MANUAL_PRICE_CHANGE' },
        signal(),
      ),
    );
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]).toMatchObject({
      status: 'APPROVED',
      reasonCodes: ['MANUAL_PRICE_CHANGE'],
    });
    const empty = await response(
      source.list({ ...query, reason: 'NEW_REASON' }, signal()),
    );
    expect(empty).toMatchObject({ items: [], total: 0 });
    const outside = await response(
      source.list({ ...query, page: 99 }, signal()),
    );
    expect(outside).toMatchObject({ items: [], total: 24, page: 99 });
  });

  it('목록과 같은 검토 상세·품목별 사유·견적 전체 사유·공급가를 반환한다', async () => {
    const list = await response(source.list(query, signal()));
    for (const row of list.items) {
      const detail = await response(source.detail(row.taskId, signal()));
      expect(detail.quote.quoteNo).toBe(row.quoteNo);
      expect(detail.status).toBe(row.status);
      expect(detail.summary.total).toBe(row.total);
      expect(detail.reasons.map(({ code }) => code)).toEqual(row.reasonCodes);
      if (detail.summary.total !== null) {
        expect(Number.isInteger(detail.summary.totalWithVat)).toBe(true);
        expect(detail.summary.totalWithVat).toBe(
          detail.summary.total + detail.summary.vat!,
        );
      }
    }
    expect(list.items[0].reasonCodes).toEqual(['DFM_FAIL', 'HIGH_AMOUNT']);
    expect(list.items[0].reviewItemNos).toEqual([1]);
    expect(
      list.items.find(
        (task) =>
          task.reasonCodes.includes('HIGH_AMOUNT') &&
          task.reasonCodes.length === 1,
      )?.reviewItemNos,
    ).toEqual([]);
    expect(list.items.some(({ total }) => total === null)).toBe(true);
  });

  it('존재하지 않는 선택은 실패하고 샘플 원본은 외부 변경으로 바뀌지 않는다', async () => {
    const task = await response(source.detail('sample-review-001', signal()));
    task.quote.quoteNo = 'changed';
    expect(
      (await response(source.detail(task.taskId, signal()))).quote.quoteNo,
    ).toBe('Q-20261102-001');
    const missing = expect(source.detail('missing', signal())).rejects.toThrow(
      '검토 건을 찾을 수 없습니다.',
    );
    await vi.runAllTimersAsync();
    await missing;
  });

  it('진행 중인 요청과 시작 전에 취소된 요청을 모두 중단한다', async () => {
    for (const alreadyAborted of [false, true]) {
      const controller = new AbortController();
      if (alreadyAborted) controller.abort();
      const pending = expect(
        source.list(query, controller.signal),
      ).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});
