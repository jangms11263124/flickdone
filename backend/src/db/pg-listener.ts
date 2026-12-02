import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { filter, map, ReplaySubject, Subject, type Observable } from 'rxjs';
import type { Env } from '../config/env';

/** 분석 완료(작업 ID)·견적 변경(견적 번호)·자연어 3D 작업 변경(작업 공개 ID) 신호 (docs/erd.md 3.13·7.5·10장) */
export type PgChannel = 'analysis_events' | 'quote_events' | 'model_job_events';
const CHANNELS: readonly PgChannel[] = [
  'analysis_events',
  'quote_events',
  'model_job_events',
];
const RETRY_MS = 5_000;
const PING_MS = 30_000;
const PING_TIMEOUT_MS = 10_000;

/**
 * 인스턴스마다 LISTEN 전용 연결 하나. 풀 연결은 반납되면 LISTEN이 풀리므로 따로 연다.
 * NOTIFY는 저장되지 않아 끊긴 동안의 신호는 사라진다 → 연결될 때마다 reconnected로 알린다
 */
@Injectable()
export class PgListener
  implements
    OnApplicationBootstrap,
    BeforeApplicationShutdown,
    OnApplicationShutdown
{
  private readonly logger = new Logger(PgListener.name);
  private readonly notifications = new Subject<{
    channel: string;
    payload: string;
  }>();
  /** (다시) 연결됨. 그사이 신호를 놓쳤을 수 있다. 첫 연결 때는 열린 SSE가 없어 아무 일도 없다 */
  readonly reconnected = new Subject<void>();
  /** 앱이 꺼진다. 열린 SSE를 끝내야 HTTP 서버가 닫힌다. 그 뒤에 열린 SSE도 바로 끝나게 기억한다 */
  readonly closing = new ReplaySubject<void>(1);
  private client: Client | undefined;
  private retry: NodeJS.Timeout | undefined;
  private ping: NodeJS.Timeout | undefined;
  private closed = false;
  /** 테스트가 줄인다 */
  retryMs = RETRY_MS;
  pingMs = PING_MS;

  constructor(private readonly config: ConfigService<Env, true>) {}

  channel(name: PgChannel): Observable<string> {
    return this.notifications.pipe(
      filter((n) => n.channel === name),
      map((n) => n.payload),
    );
  }

  /** 첫 연결은 기다린다. 실패해도 앱은 뜨고 5초마다 다시 시도한다 */
  onApplicationBootstrap(): Promise<void> {
    return this.connect();
  }

  /** Nest는 HTTP 서버를 onApplicationShutdown 전에 닫으므로 그 전에 SSE를 끝낸다 */
  beforeApplicationShutdown(): void {
    this.closing.next();
    this.closing.complete();
  }

  async onApplicationShutdown(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.ping);
    this.notifications.complete();
    this.reconnected.complete();
    await this.client?.end().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    const client = new Client({
      connectionString: this.config.get('DATABASE_URL', { infer: true }),
      options: '-c timezone=UTC',
      connectionTimeoutMillis: 10_000, // 앱 시작이 무한정 기다리지 않게
      query_timeout: PING_TIMEOUT_MS,
      application_name: 'flickdone-listener', // pg_stat_activity에서 구분
    });
    let lost = false;
    const reconnect = (error?: unknown) => {
      if (lost || this.closed) return;
      lost = true;
      clearInterval(this.ping);
      if (this.client === client) this.client = undefined;
      void client.end().catch(() => undefined); // NOSONAR: void를 지우면 no-floating-promises lint 오류(결정 D6)
      const reason = error instanceof Error ? `: ${error.message}` : '';
      this.logger.warn(
        `DB 신호 연결 끊김, ${this.retryMs / 1000}초 뒤 다시 연결${reason}`,
      );
      this.retry = setTimeout(() => void this.connect(), this.retryMs);
    };
    client.on('notification', (n) =>
      this.notifications.next({ channel: n.channel, payload: n.payload ?? '' }),
    );
    client.on('error', reconnect);
    client.on('end', () => reconnect());
    try {
      await client.connect();
      await client.query(CHANNELS.map((c) => `LISTEN ${c}`).join('; '));
    } catch (error) {
      reconnect(error);
      return;
    }
    if (this.closed || lost) {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
    // 방화벽 유휴 종료·DB 전환으로 조용히 끊긴 연결은 오류가 오지 않으므로 직접 확인한다 (보내는 것만으로 유휴 종료도 막음)
    this.ping = setInterval(
      () => void client.query('SELECT 1').catch(reconnect), // NOSONAR: void를 지우면 no-misused-promises lint 오류(결정 D6)
      this.pingMs,
    );
    this.ping.unref();
    this.reconnected.next();
  }
}
