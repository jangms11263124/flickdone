import type { MessageEvent } from '@nestjs/common';
import { Subject } from 'rxjs';
import { HEARTBEAT_MS, quoteEventStream } from './quote-events';

const UPDATED = { data: { type: 'QUOTE_UPDATED' } };

function fakeListener() {
  const quoteEvents = new Subject<string>();
  const analysisEvents = new Subject<string>();
  return {
    quoteEvents,
    analysisEvents,
    channel: (name: string) =>
      name === 'quote_events' ? quoteEvents : analysisEvents,
    reconnected: new Subject<void>(),
    closing: new Subject<void>(),
  };
}

/** -155 2단계 동작표 D·A: 견적 SSE 스트림 (HTTP 연결은 test/analysis-events.e2e-spec.ts) */
describe('quoteEventStream', () => {
  let listener: ReturnType<typeof fakeListener>;
  let seen: MessageEvent[];
  let completed: boolean;
  const open = () =>
    quoteEventStream(listener, 'Q-1').subscribe({
      next: (message) => seen.push(message),
      complete: () => (completed = true),
    });

  beforeEach(() => {
    jest.useFakeTimers();
    listener = fakeListener();
    seen = [];
    completed = false;
  });
  afterEach(() => jest.useRealTimers());

  it('18: 그 견적의 신호만 QUOTE_UPDATED로 보낸다', () => {
    const subscription = open();
    listener.quoteEvents.next('Q-2');
    listener.analysisEvents.next('Q-1');
    expect(seen).toEqual([]);
    listener.quoteEvents.next('Q-1');
    expect(seen).toEqual([UPDATED]);
    subscription.unsubscribe();
  });

  it('L1: 신호마다 새 객체 (Nest가 보낸 메시지에 id를 써 넣어도 다음 신호에 번지지 않음)', () => {
    const subscription = open();
    listener.quoteEvents.next('Q-1');
    seen[0]!.id = '1';
    listener.quoteEvents.next('Q-1');
    listener.reconnected.next();
    expect(seen.slice(1)).toEqual([UPDATED, UPDATED]);
    subscription.unsubscribe();
  });

  it('2: 신호 연결이 다시 연결되면 QUOTE_UPDATED (끊긴 동안 놓친 신호 보완)', () => {
    const subscription = open();
    listener.reconnected.next();
    expect(seen).toEqual([UPDATED]);
    subscription.unsubscribe();
  });

  it('19: 30초마다 주석 줄로 연결을 유지한다', () => {
    const subscription = open();
    jest.advanceTimersByTime(HEARTBEAT_MS - 1);
    expect(seen).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(seen).toEqual([{ comment: 'ping' }]);
    jest.advanceTimersByTime(HEARTBEAT_MS);
    expect(seen).toHaveLength(2);
    subscription.unsubscribe();
  });

  it('20: 연결이 끊기면(구독 해제) 신호·재연결·타이머를 모두 놓는다', () => {
    open().unsubscribe();
    expect(listener.quoteEvents.observed).toBe(false);
    expect(listener.reconnected.observed).toBe(false);
    expect(listener.closing.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('3: 앱이 꺼지면 스트림이 끝난다 (열린 SSE가 서버 종료를 막지 않게)', () => {
    open();
    listener.closing.next();
    expect(completed).toBe(true);
    expect(listener.quoteEvents.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
