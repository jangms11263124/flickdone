// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusAudience } from '@/components/status/status-display';
import { sampleOrderTimelineSource } from '../utils/test-sample-timeline';
import type {
  CurrentStep,
  OrderStatusEventPage,
  OrderTimelineSource,
} from '../types';
import { statusEvent, statusEventPage } from '../utils/test-status-events';
import { OrderTimeline } from './order-timeline';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const flush = (ms = 200) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function renderSample(
  orderNo: string,
  audience: StatusAudience,
  current?: CurrentStep,
) {
  const view = render(
    <OrderTimeline
      orderNo={orderNo}
      audience={audience}
      source={sampleOrderTimelineSource}
      current={current}
    />,
  );
  await flush();
  return view;
}

const timelineItems = () =>
  within(screen.getByRole('list', { name: '주문 상태 타임라인' })).getAllByRole(
    'listitem',
  );
const historyRows = () =>
  within(screen.getByRole('table', { name: '주문 상태 이력' }))
    .getAllByRole('row')
    .slice(1);
const columnHeaders = () =>
  within(screen.getByRole('table', { name: '주문 상태 이력' }))
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('주문 상태 타임라인 (고객)', () => {
  it('불러오는 동안 안내하고, 끝나면 진행 상황과 접힌 자세한 이력(상태 이력 표)을 보인다', async () => {
    render(
      <OrderTimeline
        orderNo="ORD-SAMPLE-PRINTING"
        audience="customer"
        source={sampleOrderTimelineSource}
      />,
    );

    expect(screen.getByRole('status').textContent).toBe(
      '상태 이력을 불러오는 중이에요.',
    );
    expect(screen.queryByRole('list')).toBeNull();

    await flush();

    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('heading', { name: '진행 상황' })).toBeTruthy();
    // 고객 화면은 타임라인과 같은 내용을 두 번 보이지 않게 이력 표를 진행 상황 카드 안에 접어 둔다
    expect(screen.queryByRole('heading', { name: '상태 이력' })).toBeNull();
    const details = screen
      .getByRole('table', { name: '주문 상태 이력' })
      .closest('details');
    expect(details?.open).toBe(false);
    expect(details?.querySelector('summary')?.textContent).toBe('자세한 이력');
    expect(details?.closest('section')).toBe(
      screen.getByRole('heading', { name: '진행 상황' }).closest('section'),
    );
  });

  it('진행 중인 주문: 지나온 단계에 시각이 붙고 지금 단계가 현재, 남은 단계는 예정이다', async () => {
    await renderSample('ORD-SAMPLE-PRINTING', 'customer');

    const items = timelineItems();
    expect(items.map((item) => item.getAttribute('data-node'))).toEqual([
      'event',
      'event',
      'event',
      'event',
      'upcoming',
      'upcoming',
    ]);
    expect(items[0].textContent).toContain('주문 접수');
    // 고객 화면 시각은 '11월 1일 10:00' (lib/format-date.ts)
    expect(items[0].textContent).toContain('11월 1일 10:00');
    const current = items.filter(
      (item) => item.getAttribute('aria-current') === 'step',
    );
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain('제작 중');
    expect(current[0].textContent).toContain('현재');
    expect(items[4].textContent).toContain('제작 완료');
    expect(items[4].textContent).toContain('예정');
    expect(items[5].textContent).toContain('발송 완료');
    expect(items[4].querySelector('time')).toBeNull();
  });

  it('정상 진행을 마친 주문: 예정 단계 없이 발송 완료가 현재다', async () => {
    await renderSample('ORD-SAMPLE-SHIPPED', 'customer');

    const items = timelineItems();
    expect(items).toHaveLength(6);
    expect(items.some((item) => item.textContent?.includes('예정'))).toBe(
      false,
    );
    expect(items[5].getAttribute('aria-current')).toBe('step');
    expect(items[5].textContent).toContain('발송 완료');
    // '현재' 점 · 글자는 07 제목 점과 같은 색(출고 초록, S15P31D110-326)
    const dot = items[5].querySelector('[aria-hidden="true"] > span');
    expect(dot?.className).toContain('bg-success');
    expect(dot?.className).not.toContain('bg-primary');
    expect(within(items[5]).getByText('현재').className).toContain(
      'text-success',
    );
  });

  it('운영자 화면의 현재 점은 그대로 파랑이고 시각도 숫자 꼴 그대로다', async () => {
    await renderSample('ORD-SAMPLE-SHIPPED', 'operator');

    const items = timelineItems();
    const dot = items[5].querySelector('[aria-hidden="true"] > span');
    expect(dot?.className).toContain('bg-primary');
    expect(items[0].textContent).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it('취소된 주문: 취소가 마지막이고 사유와 함께 남은 단계는 보이지 않는다', async () => {
    await renderSample('ORD-SAMPLE-CANCELLED', 'customer');

    const items = timelineItems();
    expect(items).toHaveLength(3);
    expect(items[2].getAttribute('aria-current')).toBe('step');
    expect(items[2].textContent).toContain('주문 취소');
    expect(items[2].textContent).toContain(
      '사유: 주문 조건을 다시 정하고 싶어요.',
    );
    expect(document.body.textContent).not.toContain('예정');
  });

  it('고객 화면은 다섯 칸 진행 바로, 주문 상세가 준 지금 상태에 표시한다 (QA 후속 2026-11-13)', async () => {
    await renderSample('ORD-SAMPLE-PRINTING', 'customer', {
      status: 'PRINTING',
      label: '지금 이름',
    });
    expect(
      timelineItems().map((item) => item.firstChild?.nextSibling?.textContent),
    ).toEqual([
      '주문서 확인 중 지난 단계',
      '제작 중 지금 단계',
      '제작 완료 남은 단계',
      '배송 중 남은 단계',
      '수령 완료 남은 단계',
    ]);
    const current = timelineItems().find(
      (item) => item.getAttribute('aria-current') === 'step',
    );
    // 지금 단계는 원 모양 · 굵은 이름으로 알리고 '현재' 글자는 두지 않는다 (QA 후속 2026-11-13)
    expect(current?.textContent).toContain('제작 중 지금 단계');
    expect(current?.textContent).not.toContain('현재');
    // 칸 이름은 다섯 단계 이름 그대로라 목록 칩 이름을 빌리지 않는다
    expect(document.body.textContent).not.toContain('지금 이름');
    cleanup();

    // 이력이 주문 상세보다 앞서거나 늦으면(상태가 다르면) 이름을 빌리지 않는다
    await renderSample('ORD-SAMPLE-PRINTING', 'customer', {
      status: 'QUEUED',
      label: '지금 이름',
    });
    expect(document.body.textContent).not.toContain('지금 이름');
    cleanup();

    // 운영자 화면은 상태 코드 그대로
    await renderSample('ORD-SAMPLE-PRINTING', 'operator', {
      status: 'PRINTING',
      label: '지금 이름',
    });
    expect(document.body.textContent).not.toContain('지금 이름');
  });

  it('반려된 주문: 진행 불가가 현재이고 빨간 글자로 사유와 함께 보인다', async () => {
    await renderSample('ORD-SAMPLE-REJECTED', 'customer');

    const items = timelineItems();
    expect(items).toHaveLength(3);
    expect(items[2].textContent).toContain('진행 불가');
    expect(items[2].textContent).toContain('벽 두께가 제작 기준보다');
    expect(within(items[2]).getByText('진행 불가').className).toContain(
      'text-danger',
    );
    expect(document.body.textContent).not.toContain('예정');
  });

  it('재제작 주문: 되돌림은 타임라인에 이어 붙고, 미반영 보고는 표에만 있다', async () => {
    await renderSample('ORD-SAMPLE-REMAKE', 'customer');

    const items = timelineItems();
    // 반영된 8건 + 남은 단계 3개(제작 중 · 제작 완료 · 출고). 미반영 2건은 노드가 아니다
    expect(items).toHaveLength(11);
    const rollbackNodes = items.filter((item) =>
      item.textContent?.includes('다시 만들기'),
    );
    expect(rollbackNodes).toHaveLength(2);
    // 고객 화면은 '귀책' · 품목 번호 대신 고객의 말 (S15P31D110-348)
    expect(rollbackNodes[0].textContent).toContain(
      '저희 쪽 문제로 다시 만들어요 · 추가 비용은 없어요',
    );
    expect(rollbackNodes[0].textContent).toContain('다시 만들 품목: 모든 품목');
    expect(rollbackNodes[1].textContent).toContain(
      '추가 비용을 받고 다시 만들어요',
    );
    expect(rollbackNodes[1].textContent).not.toContain('귀책');
    expect(rollbackNodes[1].textContent).toContain(
      '추가 청구 84,000원 (부가세 전)',
    );
    expect(rollbackNodes[1].textContent).toContain(
      '새 예상 납기 11월 14일 (토)',
    );
    expect(rollbackNodes[1].getAttribute('aria-current')).toBe('step');
    expect(items.some((item) => item.textContent?.includes('미반영'))).toBe(
      false,
    );
    // 고객 '자세한 이력'은 반영된 큰 단계만 보여 미반영 안내를 두지 않는다 (QA 후속 2026-11-13)
    expect(screen.queryByText(/반영되지 않은 기록/)).toBeNull();
  });

  it('재제작 주문의 고객 이력: 큰 단계와 다시 만들기만 남기고 미반영 보고는 뺀다 (QA 후속 2026-11-13)', async () => {
    await renderSample('ORD-SAMPLE-REMAKE', 'customer');

    const rows = historyRows();
    expect(rows.some((row) => row.textContent?.includes('미반영'))).toBe(false);
    const rollbacks = rows.filter((row) =>
      row.textContent?.includes('다시 만들기'),
    );
    expect(rollbacks).toHaveLength(2);
    expect(rollbacks[0].textContent).toContain('다시 만들 품목: 모든 품목');
    expect(rollbacks[1].textContent).toContain(
      '추가 청구 84,000원 (부가세 전)',
    );
    // 같은 큰 단계가 이어지면 한 줄로 묶는다
    const labels = rows.map((row) => row.querySelector('td span')?.textContent);
    for (let i = 1; i < labels.length; i += 1) {
      if (labels[i] !== '다시 만들기')
        expect(labels[i]).not.toBe(labels[i - 1]);
    }
  });

  it('고객 이력 표는 한글 상태를 보이고 순번 · 기록 시각 · 상태 코드 · 처리한 곳은 보이지 않는다', async () => {
    await renderSample('ORD-SAMPLE-SHIPPED', 'customer');

    // 시각 · 상태 두 칸, 접수 · 파일 확인 · 출력 대기는 '주문 접수' 한 줄 (QA 후속 2026-11-13)
    expect(columnHeaders()).toEqual(['시각', '상태']);
    const rows = historyRows();
    expect(rows.map((row) => row.querySelector('td')?.textContent)).toEqual([
      '주문 접수',
      '제작 중',
      '제작 완료',
      '발송 완료',
    ]);
    expect(rows[1].textContent).not.toContain('제작 시스템');
    const table = screen.getByRole('table', { name: '주문 상태 이력' });
    expect(table.textContent).not.toMatch(/PRINTING|REVIEWING|MES/);
    // 고객 이력 표에는 '시각은 한국 시간이에요'를 붙이지 않는다 (QA 102)
    expect(screen.queryByText('시각은 한국 시간이에요.')).toBeNull();
  });

  it('고객 화면 첫 이벤트는 이전 상태 없이 바뀐 상태만 보이고, 반영된 기록에 반영됨을 붙이지 않는다', async () => {
    await renderSample('ORD-SAMPLE-PRINTING', 'customer');

    // 고객 이력은 '이전 상태 → 바뀐 상태' 대신 들어온 단계 이름만 쓴다 (QA 후속 2026-11-13)
    for (const row of historyRows()) {
      expect(
        within(row).queryByRole('img', { name: '다음 상태로' }),
      ).toBeNull();
      expect(row.textContent).not.toContain('반영됨');
    }
    expect(historyRows()[0].textContent).toContain('주문 접수');
  });

  it('이력이 없으면 안내만 보이고 타임라인과 표는 없다', async () => {
    await renderSample('ORD-SAMPLE-EMPTY', 'customer');

    expect(screen.getByText('아직 기록된 상태 변경이 없어요')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('불러오지 못하면 오류를 알리고, 다시 시도하면 받은 이력을 보인다', async () => {
    let fail = true;
    const read = vi.fn<OrderTimelineSource['events']>(async () => {
      if (fail) throw new Error('network');
      return statusEventPage([statusEvent(1)]);
    });
    render(
      <OrderTimeline
        orderNo="ORD-1"
        audience="customer"
        source={{ events: read }}
      />,
    );
    await flush(0);

    expect(screen.getByRole('alert').textContent).toContain(
      '상태 이력을 불러오지 못했어요',
    );
    expect(screen.queryByRole('table')).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    await flush(0);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(timelineItems()[0].textContent).toContain('접수');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('오류 샘플은 다시 시도해도 같은 오류 화면으로 돌아온다', async () => {
    await renderSample('ORD-SAMPLE-ERROR', 'customer');

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await flush();

    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('사유에 HTML이 있어도 글자 그대로 보인다', async () => {
    const source: OrderTimelineSource = {
      events: async () =>
        statusEventPage([
          statusEvent(1, { reason: '<img src=x onerror=alert(1)>' }),
        ]),
    };
    render(
      <OrderTimeline orderNo="ORD-1" audience="customer" source={source} />,
    );
    await flush(0);

    expect(document.querySelector('img')).toBeNull();
    // 타임라인에 한 번. 고객 이력은 취소 · 진행 불가 · 다시 만들기 줄에만 사유를 붙인다
    expect(
      screen.getAllByText('사유: <img src=x onerror=alert(1)>'),
    ).toHaveLength(1);
  });

  it('모르는 상태 코드가 와도 화면이 깨지지 않고, 고객에게는 코드 대신 대체 문구로 보인다', async () => {
    const source: OrderTimelineSource = {
      events: async () =>
        statusEventPage([
          statusEvent(1),
          statusEvent(2, {
            fromStatus: 'RECEIVED',
            toStatus: 'ON_HOLD' as never,
          }),
        ]),
    };
    render(
      <OrderTimeline orderNo="ORD-1" audience="customer" source={source} />,
    );
    await flush(0);

    expect(timelineItems().at(-1)?.textContent).toContain('상태 확인 중');
    // 고객 이력은 모르는 상태를 줄로 두지 않는다
    expect(historyRows()).toHaveLength(1);
    expect(document.body.textContent).not.toContain('ON_HOLD');
  });
});

describe('주문 상태 타임라인 (운영자)', () => {
  it('상태 코드로 보이고 순번과 서버 기록 시각이 더해진다', async () => {
    await renderSample('ORD-SAMPLE-PRINTING', 'operator');

    expect(columnHeaders()).toEqual([
      '순번',
      '발생 시각',
      '기록 시각',
      '상태 변경',
      '처리 결과',
      '처리 주체',
      '사유·상세',
    ]);
    const items = timelineItems();
    expect(items[0].textContent).toContain('RECEIVED');
    const current = items.find(
      (item) => item.getAttribute('aria-current') === 'step',
    );
    expect(current?.textContent).toContain('PRINTING');
    expect(items[4].textContent).toContain('COMPLETED');
    expect(items[4].textContent).toContain('예정');
    const rows = historyRows();
    expect(rows[0].textContent).toContain('고객 · WEB');
    expect(rows[1].textContent).toContain('운영자 · WEB');
    expect(rows[3].textContent).toContain('외부 시스템 · MES');
    expect(
      screen.getByText(/발생 시각은 실제로 일어난 때, 기록 시각은/),
    ).toBeTruthy();
  });

  it('늦게 도착한 보고는 발생 시각과 기록 시각이 다르게 보인다', async () => {
    await renderSample('ORD-SAMPLE-REMAKE', 'operator');

    const late = historyRows().find((row) =>
      row.textContent?.includes('미반영 · 늦게 도착'),
    );
    expect(late).toBeTruthy();
    const cells = within(late as HTMLElement).getAllByRole('cell');
    // 발생 11:00(02:00Z), 기록 12:30(03:30Z) 한국 시간
    expect(cells[0].textContent).toBe('2026-11-02 11:00');
    expect(cells[1].textContent).toBe('2026-11-02 12:30');
    expect(late?.textContent).toContain('발생 시각이 마지막 반영 시각보다');
  });

  it('되돌림 배지와 미반영 배지가 다른 톤으로 보인다', async () => {
    await renderSample('ORD-SAMPLE-REMAKE', 'operator');

    const rows = historyRows();
    const rollback = rows.find(
      (row) => row.getAttribute('data-rollback') === 'true',
    );
    const unapplied = rows.find(
      (row) => row.getAttribute('data-applied') === 'false',
    );
    const badges = (row: HTMLElement | undefined) =>
      Array.from(row?.querySelectorAll('[data-slot="badge"]') ?? []).map(
        (badge) => [badge.textContent, badge.getAttribute('data-tone')],
      );
    expect(badges(rollback)).toContainEqual(['재제작 되돌림', 'warning']);
    expect(badges(unapplied)).toContainEqual(['미반영 · 중복 보고', 'neutral']);
  });
});

describe('주문 상태 타임라인 요청 관리', () => {
  it('화면을 떠나면 진행 중인 요청을 취소한다', async () => {
    const signals: AbortSignal[] = [];
    const source: OrderTimelineSource = {
      events: (_orderNo, _query, signal) => {
        signals.push(signal);
        return new Promise<OrderStatusEventPage>(() => {});
      },
    };
    const { unmount } = render(
      <OrderTimeline orderNo="ORD-1" audience="customer" source={source} />,
    );
    await flush(0);

    expect(signals[0].aborted).toBe(false);
    unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it('주문이 바뀌면 앞 주문의 이력을 숨기고 앞 요청을 취소하며, 늦게 온 앞 응답은 반영하지 않는다', async () => {
    const pending = new Map<
      string,
      {
        signal: AbortSignal;
        reply: ReturnType<typeof deferred<OrderStatusEventPage>>;
      }
    >();
    const source: OrderTimelineSource = {
      events: (orderNo, _query, signal) => {
        const reply = deferred<OrderStatusEventPage>();
        pending.set(orderNo, { signal, reply });
        return reply.promise;
      },
    };
    const { rerender } = render(
      <OrderTimeline orderNo="A" audience="customer" source={source} />,
    );
    await flush(0);
    await act(async () => {
      pending.get('A')?.reply.resolve(statusEventPage([statusEvent(1)]));
    });
    expect(timelineItems()[0].textContent).toContain('접수');

    rerender(<OrderTimeline orderNo="B" audience="customer" source={source} />);

    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    expect(pending.get('A')?.signal.aborted).toBe(true);
    expect(pending.get('B')?.signal.aborted).toBe(false);

    await act(async () => {
      pending
        .get('B')
        ?.reply.resolve(
          statusEventPage([
            statusEvent(1, { toStatus: 'REVIEWING', fromStatus: 'RECEIVED' }),
          ]),
        );
    });
    expect(timelineItems()[0].textContent).toContain('확인 중');
  });

  it('취소된 앞 요청의 응답이 뒤늦게 와도 지금 주문의 로딩을 덮어쓰지 않는다', async () => {
    const replies: Record<
      string,
      ReturnType<typeof deferred<OrderStatusEventPage>>
    > = {};
    const source: OrderTimelineSource = {
      events: (orderNo) => {
        replies[orderNo] = deferred<OrderStatusEventPage>();
        return replies[orderNo].promise;
      },
    };
    const { rerender } = render(
      <OrderTimeline orderNo="A" audience="customer" source={source} />,
    );
    await flush(0);
    rerender(<OrderTimeline orderNo="B" audience="customer" source={source} />);
    await flush(0);

    await act(async () => {
      replies.A.resolve(statusEventPage([statusEvent(1)]));
    });

    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
  });

  it('같은 주문을 다시 그려도 다시 부르지 않는다', async () => {
    const read = vi.fn<OrderTimelineSource['events']>(async () =>
      statusEventPage([statusEvent(1)]),
    );
    const { rerender } = render(
      <OrderTimeline
        orderNo="A"
        audience="customer"
        source={{ events: read }}
      />,
    );
    await flush(0);

    rerender(
      <OrderTimeline
        orderNo="A"
        audience="operator"
        source={{ events: read }}
      />,
    );
    await flush(0);

    expect(read).toHaveBeenCalledTimes(1);
    expect(timelineItems()[0].textContent).toContain('RECEIVED');
  });

  it('refreshToken이 바뀌면 보이던 이력을 둔 채 조용히 다시 받아 새 이력으로 바꾼다', async () => {
    const read = vi.fn<OrderTimelineSource['events']>(async () =>
      statusEventPage([statusEvent(1)]),
    );
    const { rerender } = render(
      <OrderTimeline
        orderNo="A"
        audience="customer"
        source={{ events: read }}
        refreshToken={0}
      />,
    );
    await flush(0);
    expect(timelineItems().length).toBeGreaterThan(0);

    read.mockImplementation(async () =>
      statusEventPage([
        statusEvent(1),
        statusEvent(2, { fromStatus: 'RECEIVED', toStatus: 'REVIEWING' }),
      ]),
    );
    rerender(
      <OrderTimeline
        orderNo="A"
        audience="customer"
        source={{ events: read }}
        refreshToken={1}
      />,
    );

    // 다시 받는 동안에도 보이던 이력이 그대로이고 불러오는 중 안내로 바뀌지 않는다
    expect(screen.getByRole('status').textContent).toBe('');
    expect(timelineItems().length).toBeGreaterThan(0);
    await flush(0);

    expect(read).toHaveBeenCalledTimes(2);
    expect(timelineItems()[1].textContent).toContain('확인 중');
    expect(timelineItems()[1].getAttribute('aria-current')).toBe('step');
  });

  it('조용히 다시 받다 실패해도 보이던 이력은 지우지 않고 최신이 아닐 수 있다고 알리며, 다시 확인하면 풀린다', async () => {
    let fail = false;
    const read = vi.fn<OrderTimelineSource['events']>(async () => {
      if (fail) throw new Error('network');
      return statusEventPage([statusEvent(1)]);
    });
    const { rerender } = render(
      <OrderTimeline
        orderNo="A"
        audience="customer"
        source={{ events: read }}
        refreshToken={0}
      />,
    );
    await flush(0);

    fail = true;
    rerender(
      <OrderTimeline
        orderNo="A"
        audience="customer"
        source={{ events: read }}
        refreshToken={1}
      />,
    );
    await flush(0);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('최신 상태 이력을 확인하지 못했어요');
    expect(timelineItems()[0].textContent).toContain('접수');
    // 처음 받기 실패 화면으로 바뀌지 않는다
    expect(screen.queryByText('상태 이력을 불러오지 못했어요')).toBeNull();

    fail = false;
    fireEvent.click(
      within(alert).getByRole('button', { name: '다시 확인하기' }),
    );
    await flush(0);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(timelineItems()[0].textContent).toContain('접수');
  });
});

describe('고객 화면 규칙 (docs/ui-rules.md)', () => {
  it('고객 이력은 두 칸 표 하나라 휴대폰에서도 같고, 운영자 이력은 가로로 미는 표 하나다', async () => {
    const { unmount } = await renderSample('ORD-SAMPLE-REMAKE', 'customer');

    expect(
      screen.queryByRole('list', { name: '주문 상태 이력 목록' }),
    ).toBeNull();
    expect(
      screen.getAllByRole('table', { name: '주문 상태 이력' }),
    ).toHaveLength(1);

    unmount();
    await renderSample('ORD-SAMPLE-REMAKE', 'operator');

    expect(
      screen.queryByRole('list', { name: '주문 상태 이력 목록' }),
    ).toBeNull();
    expect(
      screen.getByRole('region', { name: '주문 상태 이력 표' }).className,
    ).not.toContain('max-lg:hidden');
  });

  it('고객 화면의 되돌림은 노랑이 아니고 운영자 화면만 노랑이다 (노랑은 고객이 할 일에만)', async () => {
    const { unmount } = await renderSample('ORD-SAMPLE-REMAKE', 'customer');
    const tagOf = (tag: string) =>
      within(
        timelineItems().find((item) =>
          item.textContent?.includes(tag),
        ) as HTMLElement,
      ).getByText(tag);

    expect(tagOf('다시 만들기').className).toContain('text-muted-foreground');
    expect(tagOf('다시 만들기').className).not.toContain('text-warning');

    unmount();
    await renderSample('ORD-SAMPLE-REMAKE', 'operator');

    expect(tagOf('재제작으로 되돌림').className).toContain('text-warning');
  });

  it('이력 없음 안내는 상자 없이 가운데에 둔다', async () => {
    await renderSample('ORD-SAMPLE-EMPTY', 'customer');

    const notice = screen.getByText('아직 기록된 상태 변경이 없어요')
      .parentElement as HTMLElement;
    expect(notice.className).not.toContain('border');
    expect(notice.className).toContain('justify-items-center');
  });

  it('구역은 카드로 묶이고 제목은 text-title font-semibold다', async () => {
    await renderSample('ORD-SAMPLE-PRINTING', 'customer');

    for (const name of ['진행 상황']) {
      const heading = screen.getByRole('heading', { name });
      expect(heading.className).toContain('text-title');
      expect(heading.className).toContain('font-semibold');
      expect(heading.closest('section')?.className).toContain('bg-card');
    }
  });
});
