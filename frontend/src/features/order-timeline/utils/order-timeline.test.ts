import { describe, expect, it } from 'vitest';
import {
  appliedEvents,
  buildTimeline,
  currentStatus,
  unappliedCount,
  type TimelineNode,
} from './order-timeline';
import { statusEvent } from './test-status-events';

const label = (node: TimelineNode) =>
  node.kind === 'event' ? node.event.toStatus : `예정 ${node.status}`;

describe('주문 상태 타임라인', () => {
  it('진행 중인 주문은 반영된 이벤트 뒤에 남은 정상 단계를 예정으로 붙인다', () => {
    const nodes = buildTimeline([
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
    ]);

    expect(nodes.map(label)).toEqual([
      'RECEIVED',
      'REVIEWING',
      '예정 QUEUED',
      '예정 PRINTING',
      '예정 COMPLETED',
      '예정 SHIPPED',
    ]);
    expect(nodes[0]).toMatchObject({ kind: 'event', current: false });
    expect(nodes[1]).toMatchObject({ kind: 'event', current: true });
  });

  it('출고된 주문은 예정 단계 없이 마지막 이벤트가 현재다', () => {
    const nodes = buildTimeline([
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
      statusEvent(3, { fromStatus: 'REVIEWING', toStatus: 'QUEUED' }),
      statusEvent(4, { fromStatus: 'QUEUED', toStatus: 'PRINTING' }),
      statusEvent(5, { fromStatus: 'PRINTING', toStatus: 'COMPLETED' }),
      statusEvent(6, { fromStatus: 'COMPLETED', toStatus: 'SHIPPED' }),
    ]);

    expect(nodes.every((node) => node.kind === 'event')).toBe(true);
    expect(
      nodes.filter((node) => node.kind === 'event' && node.current),
    ).toHaveLength(1);
    expect(nodes.at(-1)).toMatchObject({ current: true });
  });

  it.each(['CANCELLED', 'REJECTED'] as const)(
    '%s로 끝난 주문은 남은 단계를 예정으로 보이지 않는다',
    (toStatus) => {
      const nodes = buildTimeline([
        statusEvent(1),
        statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
        statusEvent(3, { fromStatus: 'REVIEWING', toStatus }),
      ]);

      expect(nodes.map(label)).toEqual(['RECEIVED', 'REVIEWING', toStatus]);
      expect(currentStatus([statusEvent(1, { toStatus })])).toBe(toStatus);
    },
  );

  it('재제작 되돌림은 지나온 단계를 지우지 않고 이어 붙으며 제작 대기부터 다시 예정이 된다', () => {
    const nodes = buildTimeline([
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
      statusEvent(3, { fromStatus: 'REVIEWING', toStatus: 'QUEUED' }),
      statusEvent(4, { fromStatus: 'QUEUED', toStatus: 'PRINTING' }),
      statusEvent(5, { fromStatus: 'PRINTING', toStatus: 'COMPLETED' }),
      statusEvent(6, {
        fromStatus: 'COMPLETED',
        toStatus: 'QUEUED',
        isRollback: true,
        fault: 'COMPANY',
      }),
    ]);

    expect(nodes.map(label)).toEqual([
      'RECEIVED',
      'REVIEWING',
      'QUEUED',
      'PRINTING',
      'COMPLETED',
      'QUEUED',
      '예정 PRINTING',
      '예정 COMPLETED',
      '예정 SHIPPED',
    ]);
    expect(nodes[5]).toMatchObject({
      kind: 'event',
      current: true,
      event: { isRollback: true },
    });
  });

  it('반영되지 않은 보고는 타임라인에 넣지 않고 현재 상태도 바꾸지 않는다', () => {
    const events = [
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
      statusEvent(3, {
        fromStatus: 'REVIEWING',
        toStatus: 'PRINTING',
        applied: false,
        notAppliedReason: 'LATE',
      }),
    ];

    expect(appliedEvents(events).map((event) => event.seq)).toEqual([1, 2]);
    expect(unappliedCount(events)).toBe(1);
    expect(currentStatus(events)).toBe('REVIEWING');
    expect(buildTimeline(events).map(label)).not.toContain('PRINTING');
  });

  it('명세에 없는 상태가 현재면 어디까지 왔는지 알 수 없어 예정 단계를 붙이지 않는다', () => {
    const nodes = buildTimeline([
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'ON_HOLD' as never }),
    ]);

    expect(nodes.map(label)).toEqual(['RECEIVED', 'ON_HOLD']);
  });

  it('이벤트가 없거나 반영된 것이 없으면 현재 상태도 타임라인도 없다', () => {
    const unapplied = statusEvent(1, {
      applied: false,
      notAppliedReason: 'DUPLICATE',
    });

    expect(currentStatus([])).toBeNull();
    expect(buildTimeline([])).toEqual([]);
    expect(currentStatus([unapplied])).toBeNull();
    expect(buildTimeline([unapplied])).toEqual([]);
  });
});
