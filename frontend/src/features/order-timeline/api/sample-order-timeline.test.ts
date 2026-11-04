import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTimeline, currentStatus } from '../utils/order-timeline';
import { loadStatusEvents } from './load-status-events';
import {
  isSampleOrderNo,
  sampleOrderTimelineSource,
} from './sample-order-timeline';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function load(orderNo: string) {
  const request = loadStatusEvents(
    sampleOrderTimelineSource,
    orderNo,
    new AbortController().signal,
  );
  // 거부를 미리 붙여 두어 타이머를 기다리는 동안 처리되지 않은 거부로 보이지 않게 한다
  const settled = request.then(
    (events) => ({ events }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(200);
  return settled;
}

describe('샘플 주문 이력', () => {
  it.each([
    ['ORD-SAMPLE-SHIPPED', 'SHIPPED'],
    ['ORD-SAMPLE-PRINTING', 'PRINTING'],
    ['ORD-SAMPLE-CANCELLED', 'CANCELLED'],
    ['ORD-SAMPLE-REJECTED', 'REJECTED'],
    ['ORD-SAMPLE-REMAKE', 'QUEUED'],
  ])('%s의 현재 상태는 %s다', async (orderNo, status) => {
    const result = await load(orderNo);

    expect('events' in result && currentStatus(result.events)).toBe(status);
  });

  it('seq는 1부터 빠짐없이 이어지고 발생 시각은 ISO 형식이다', async () => {
    const result = await load('ORD-SAMPLE-REMAKE');

    if (!('events' in result)) throw new Error('이력을 받지 못했습니다.');
    expect(result.events.map((event) => event.seq)).toEqual(
      result.events.map((_, index) => index + 1),
    );
    for (const event of result.events) {
      expect(event.occurredAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      expect(event.recordedAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
    }
  });

  it('재제작 샘플은 되돌림 두 건(회사·고객 귀책)과 미반영 두 건(늦게 도착·중복)을 담는다', async () => {
    const result = await load('ORD-SAMPLE-REMAKE');

    if (!('events' in result)) throw new Error('이력을 받지 못했습니다.');
    const rollbacks = result.events.filter((event) => event.isRollback);
    const unapplied = result.events.filter((event) => !event.applied);
    expect(rollbacks.map((event) => event.fault)).toEqual([
      'COMPANY',
      'CUSTOMER',
    ]);
    expect(rollbacks[1]).toMatchObject({
      remakeChargeKrw: 84_000,
      remakeDueDate: '2026-11-14',
    });
    expect(unapplied.map((event) => event.notAppliedReason)).toEqual([
      'DUPLICATE',
      'LATE',
    ]);
    // 미반영 보고는 타임라인 노드가 되지 않는다
    const nodes = buildTimeline(result.events);
    expect(
      nodes.filter((node) => node.kind === 'event' && !node.event.applied),
    ).toEqual([]);
  });

  it('이력 없음 샘플은 빈 목록을 돌려준다', async () => {
    const result = await load('ORD-SAMPLE-EMPTY');

    expect(result).toEqual({ events: [] });
  });

  it('오류 샘플과 샘플에 없는 주문은 요청이 실패한다', async () => {
    expect(await load('ORD-SAMPLE-ERROR')).toHaveProperty('error');
    expect(await load('ORD-261020-0003')).toHaveProperty('error');
  });

  it('샘플 주문번호만 샘플로 알아본다 (실제 주문번호와 prototype 이름은 아니다)', () => {
    expect(isSampleOrderNo('ORD-SAMPLE-SHIPPED')).toBe(true);
    expect(isSampleOrderNo('ORD-SAMPLE-ERROR')).toBe(true);
    expect(isSampleOrderNo('ORD-SAMPLE-UNKNOWN')).toBe(false);
    expect(isSampleOrderNo('ORD-261020-0003')).toBe(false);
    expect(isSampleOrderNo('constructor')).toBe(false);
    expect(isSampleOrderNo('')).toBe(false);
  });

  it('요청을 취소하면 지연 응답을 내지 않고 AbortError로 거부한다', async () => {
    const controller = new AbortController();
    const request = sampleOrderTimelineSource.events(
      'ORD-SAMPLE-SHIPPED',
      { page: 1, size: 100 },
      controller.signal,
    );
    const rejected = expect(request).rejects.toMatchObject({
      name: 'AbortError',
    });

    controller.abort();
    await rejected;
  });

  it('이미 취소된 신호로 부르면 바로 거부한다', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      sampleOrderTimelineSource.events(
        'ORD-SAMPLE-SHIPPED',
        { page: 1, size: 100 },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('쪽 나누기를 지킨다', async () => {
    const request = sampleOrderTimelineSource.events(
      'ORD-SAMPLE-SHIPPED',
      { page: 2, size: 4 },
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(200);
    const page = await request;

    expect(page.items.map((event) => event.seq)).toEqual([5, 6]);
    expect(page).toMatchObject({ page: 2, size: 4, total: 6 });
  });
});
