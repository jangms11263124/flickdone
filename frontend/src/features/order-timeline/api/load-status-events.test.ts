import { describe, expect, it, vi } from 'vitest';
import type { OrderStatusEventPage, OrderTimelineSource } from '../types';
import { statusEvent, statusEventPage } from '../utils/test-status-events';
import {
  loadStatusEvents,
  STATUS_EVENT_PAGE_SIZE,
  toStatusEvent,
} from './load-status-events';

const signal = new AbortController().signal;

function pagedSource(total: number) {
  const events = Array.from({ length: total }, (_, index) =>
    statusEvent(index + 1),
  );
  const read = vi.fn<OrderTimelineSource['events']>(
    async (_orderNo, { page, size }) => {
      const start = (page - 1) * size;
      return statusEventPage(events.slice(start, start + size), {
        page,
        size,
        total,
      });
    },
  );
  return { source: { events: read }, calls: read.mock.calls };
}

describe('상태 이력 전체 읽기', () => {
  it('한 쪽에 다 들어오면 한 번만 부르고 size는 API 최대값으로 보낸다', async () => {
    const { source, calls } = pagedSource(6);

    const events = await loadStatusEvents(source, 'ORD-1', signal);

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'ORD-1',
      { page: 1, size: STATUS_EVENT_PAGE_SIZE },
      signal,
    ]);
  });

  it('여러 쪽이면 total만큼 끝까지 이어서 받는다', async () => {
    const { source, calls } = pagedSource(250);

    const events = await loadStatusEvents(source, 'ORD-1', signal);

    expect(events).toHaveLength(250);
    expect(calls.map(([, query]) => query.page)).toEqual([1, 2, 3]);
  });

  it('seq 오름차순으로 정렬해 돌려준다', async () => {
    const source: OrderTimelineSource = {
      events: async () =>
        statusEventPage([statusEvent(3), statusEvent(1), statusEvent(2)]),
    };

    const events = await loadStatusEvents(source, 'ORD-1', signal);

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it('total이 실제보다 커도 빈 쪽이 오면 멈춘다', async () => {
    const events = vi.fn<OrderTimelineSource['events']>(async (_o, { page }) =>
      page === 1
        ? statusEventPage([statusEvent(1)], { total: 5 })
        : statusEventPage([], { page, total: 5 }),
    );

    const result = await loadStatusEvents({ events }, 'ORD-1', signal);

    expect(result).toHaveLength(1);
    expect(events).toHaveBeenCalledTimes(2);
  });

  it('이력이 없으면 빈 목록이다', async () => {
    const source: OrderTimelineSource = {
      events: async () => statusEventPage([]),
    };

    expect(await loadStatusEvents(source, 'ORD-1', signal)).toEqual([]);
  });

  it('중간 쪽이 실패하면 받은 일부를 내놓지 않고 오류를 그대로 던진다', async () => {
    const events = vi.fn<OrderTimelineSource['events']>(
      async (_o, { page }) => {
        if (page === 2) throw new Error('network');
        return statusEventPage([statusEvent(1)], { total: 150 });
      },
    );

    await expect(loadStatusEvents({ events }, 'ORD-1', signal)).rejects.toThrow(
      'network',
    );
  });
});

describe('MES 모양 이벤트', () => {
  it('작업자·귀책·청구가 없는 응답은 빈 값으로 채운다', () => {
    const mes: OrderStatusEventPage['items'][number] = {
      seq: 1,
      fromStatus: 'QUEUED',
      toStatus: 'PRINTING',
      applied: true,
      notAppliedReason: null,
      isRollback: false,
      rollbackItemNos: null,
      reason: null,
      source: 'MES',
      occurredAt: '2026-11-01T05:00:00Z',
      recordedAt: '2026-11-01T05:00:01Z',
    };

    expect(toStatusEvent(mes)).toMatchObject({
      actorType: null,
      fault: null,
      remakeChargeKrw: null,
      remakeDueDate: null,
      source: 'MES',
    });
  });

  it('고객·운영자 모양은 그대로 둔다', () => {
    const event = statusEvent(1, { actorType: 'CUSTOMER' });

    expect(toStatusEvent(event)).toBe(event);
  });
});
