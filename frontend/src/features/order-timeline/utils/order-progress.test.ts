import { describe, expect, it } from 'vitest';
import {
  customerHistoryRows,
  progressIndex,
  progressSteps,
} from './order-progress';
import { statusEvent } from './test-status-events';

const events = [
  statusEvent(1, { occurredAt: '2026-11-10T02:00:00Z' }),
  statusEvent(2, {
    fromStatus: 'RECEIVED',
    toStatus: 'REVIEWING',
    occurredAt: '2026-11-11T00:00:00Z',
  }),
  statusEvent(3, {
    fromStatus: 'REVIEWING',
    toStatus: 'PRINTING',
    occurredAt: '2026-11-12T01:00:00Z',
  }),
];

describe('진행 상황 바 다섯 칸', () => {
  it('접수 · 파일 확인 · 출력 대기는 주문서 확인 중, 취소 · 반려는 바 밖', () => {
    expect(progressIndex('RECEIVED')).toBe(0);
    expect(progressIndex('QUEUED')).toBe(0);
    expect(progressIndex('PRINTING')).toBe(1);
    expect(progressIndex('SHIPPED')).toBe(3);
    expect(progressIndex('CANCELLED')).toBe(-1);
    expect(progressIndex('REJECTED')).toBe(-1);
  });

  it('지난 · 지금 칸에 그 단계에 들어온 날을 붙이고, 수령 완료는 켜지지 않는다', () => {
    expect(progressSteps('PRINTING', events)).toEqual([
      { label: '주문서 확인 중', state: 'done', date: '11월 10일' },
      { label: '제작 중', state: 'current', date: '11월 12일' },
      { label: '제작 완료', state: 'upcoming', date: null },
      { label: '배송 중', state: 'upcoming', date: null },
      { label: '수령 완료', state: 'upcoming', date: null },
    ]);
  });

  it('반영되지 않은 기록은 날짜로 쓰지 않는다', () => {
    const unapplied = [
      ...events.slice(0, 2),
      statusEvent(3, {
        fromStatus: 'REVIEWING',
        toStatus: 'PRINTING',
        applied: false,
      }),
    ];
    expect(progressSteps('REVIEWING', unapplied)[1]).toEqual({
      label: '제작 중',
      state: 'upcoming',
      date: null,
    });
  });
});

describe('고객 자세한 이력 줄', () => {
  it('큰 단계에 처음 들어온 때만 한 줄씩, 미반영 기록은 뺀다', () => {
    const shipped = [
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
      statusEvent(3, { fromStatus: 'REVIEWING', toStatus: 'QUEUED' }),
      statusEvent(4, { fromStatus: 'QUEUED', toStatus: 'PRINTING' }),
      statusEvent(5, {
        fromStatus: 'QUEUED',
        toStatus: 'PRINTING',
        applied: false,
      }),
      statusEvent(6, { fromStatus: 'PRINTING', toStatus: 'COMPLETED' }),
      statusEvent(7, { fromStatus: 'COMPLETED', toStatus: 'SHIPPED' }),
    ];
    expect(
      customerHistoryRows(shipped).map(({ event, label }) => [
        event.seq,
        label,
      ]),
    ).toEqual([
      [1, '주문 접수'],
      [4, '제작 중'],
      [6, '제작 완료'],
      [7, '발송 완료'],
    ]);
  });

  it('재제작으로 되돌아가면 다시 만들기 줄을 두고 사유를 붙인다', () => {
    const rows = customerHistoryRows([
      statusEvent(1),
      statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'PRINTING' }),
      statusEvent(3, {
        fromStatus: 'PRINTING',
        toStatus: 'REVIEWING',
        isRollback: true,
      }),
      statusEvent(4, { fromStatus: 'REVIEWING', toStatus: 'PRINTING' }),
    ]);
    expect(rows.map(({ label, withNotes }) => [label, withNotes])).toEqual([
      ['주문 접수', false],
      ['제작 중', false],
      ['다시 만들기', true],
      ['제작 중', false],
    ]);
  });
});
