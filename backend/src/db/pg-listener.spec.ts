import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import type { Env } from '../config/env';
import { PgListener } from './pg-listener';

jest.mock('pg');

class FakeClient extends EventEmitter {
  connect = jest.fn(() => Promise.resolve());
  end = jest.fn(() => Promise.resolve());
  query = jest.fn<Promise<{ rows: [] }>, [string]>(() =>
    Promise.resolve({ rows: [] }),
  );
}

/** -155 2단계: DB 신호 연결 (실제 DB 연결 끊김은 test/analysis-events.e2e-spec.ts의 2번) */
describe('PgListener', () => {
  const config = {
    get: () => 'postgres://listener.test/db',
  } as unknown as ConfigService<Env, true>;
  let clients: FakeClient[];
  let failConnect: number;
  let listener: PgListener;
  let reconnected: number;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    clients = [];
    failConnect = 0;
    (Client as unknown as jest.Mock).mockImplementation(() => {
      const client = new FakeClient();
      if (failConnect > 0) {
        failConnect -= 1;
        client.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      }
      clients.push(client);
      return client;
    });
    listener = new PgListener(config);
    reconnected = 0;
    listener.reconnected.subscribe(() => (reconnected += 1));
  });
  afterEach(async () => {
    await listener.onApplicationShutdown();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const pings = (client: FakeClient) =>
    client.query.mock.calls.filter(([text]) => text === 'SELECT 1').length;

  it('연결되면 세 채널을 LISTEN하고 신호를 채널별로 전달한다', async () => {
    await listener.onApplicationBootstrap();
    expect(clients[0]!.query).toHaveBeenCalledWith(
      'LISTEN analysis_events; LISTEN quote_events; LISTEN model_job_events',
    );
    const quotes: string[] = [];
    listener.channel('quote_events').subscribe((no) => quotes.push(no));
    clients[0]!.emit('notification', {
      channel: 'analysis_events',
      payload: 'j',
    });
    clients[0]!.emit('notification', {
      channel: 'quote_events',
      payload: 'Q-1',
    });
    expect(quotes).toEqual(['Q-1']);
  });

  it('30초마다 SELECT 1로 확인하고, 실패(조용히 끊김)하면 닫고 5초 뒤 다시 연결해 알린다', async () => {
    await listener.onApplicationBootstrap();
    expect(reconnected).toBe(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(pings(clients[0]!)).toBe(1);
    expect(clients).toHaveLength(1); // 성공하면 그대로

    clients[0]!.query.mockRejectedValueOnce(new Error('Query read timeout'));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(clients[0]!.end).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(clients).toHaveLength(2);
    expect(reconnected).toBe(2);
    // 끊긴 연결은 더 확인하지 않고 새 연결을 확인한다
    await jest.advanceTimersByTimeAsync(30_000);
    expect(pings(clients[0]!)).toBe(2);
    expect(pings(clients[1]!)).toBe(1);
  });

  it('L2: 첫 연결이 실패해도 앱은 뜨고, 나중에 붙으면 알린다', async () => {
    failConnect = 1;
    await listener.onApplicationBootstrap();
    expect(reconnected).toBe(0);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(clients).toHaveLength(2);
    expect(reconnected).toBe(1);
  });

  it('오류와 연결 종료가 함께 와도 한 번만 다시 연결한다', async () => {
    await listener.onApplicationBootstrap();
    clients[0]!.emit('error', new Error('terminating connection'));
    clients[0]!.emit('end');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(clients).toHaveLength(2);
  });

  it('앱이 꺼지면 연결을 닫고 다시 연결·확인하지 않는다', async () => {
    await listener.onApplicationBootstrap();
    await listener.onApplicationShutdown();
    expect(clients[0]!.end).toHaveBeenCalled();
    clients[0]!.emit('end');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(clients).toHaveLength(1);
    expect(pings(clients[0]!)).toBe(0);
  });
});
