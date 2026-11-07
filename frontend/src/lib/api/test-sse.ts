import { vi } from 'vitest';
import { fakeBackend, type BackendCall } from './test-backend';

type Handler = Parameters<typeof fakeBackend>[0][string];
/** 신호 연결 종류. 경로로 가른다: 말로 만들기 작업(14장) · 견적(5장) */
export type StreamKind = 'model-jobs' | 'quotes';
type EventType = 'MODEL_JOB_UPDATED' | 'PING' | 'QUOTE_UPDATED';

function kindOf(path: string): StreamKind {
  return path.includes('/quotes/') ? 'quotes' : 'model-jobs';
}

/**
 * 변경 신호(SSE)까지 흉내 내는 가짜 백엔드. `GET …/events`는 열린 채로 두고 push로 이벤트를 보낸다.
 * routes에 그 `GET …/events`가 있으면 그 응답을 그대로 돌려준다(404 · 403처럼 스트림을 열지 않는 실패).
 * 실제 fetch처럼 요청을 끊으면(abort) 본문 읽기가 AbortError로 끝난다
 */
export function sseBackend(routes: Record<string, Handler>) {
  const encoder = new TextEncoder();
  const streams: {
    path: string;
    kind: StreamKind;
    controller: ReadableStreamDefaultController<Uint8Array>;
    signal: AbortSignal | null;
    closed: boolean;
  }[] = [];
  const calls: BackendCall[] = fakeBackend(routes);
  const inner = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    if (
      !url.pathname.endsWith('/events') ||
      routes[`${init.method ?? 'GET'} ${url.pathname}`]
    ) {
      return inner(input, init);
    }
    calls.push({
      method: init.method ?? 'GET',
      path: url.pathname,
      headers: new Headers(init.headers),
      credentials: init.credentials,
      body: undefined,
    });
    const signal = init.signal ?? null;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        signal?.addEventListener('abort', () =>
          c.error(new DOMException('Aborted', 'AbortError')),
        );
      },
    });
    streams.push({
      path: url.pathname,
      kind: kindOf(url.pathname),
      controller,
      signal,
      closed: false,
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const live = (kind?: StreamKind) =>
    streams.filter(
      (s) => !s.signal?.aborted && !s.closed && (!kind || s.kind === kind),
    );
  const latest = (kind?: StreamKind) => live(kind).at(-1);
  const send = (kind: StreamKind, text: string) =>
    latest(kind)?.controller.enqueue(encoder.encode(text));
  return {
    calls,
    streams,
    /** 그 종류의 가장 최근 연결로 이벤트를 보낸다 (QUOTE_UPDATED는 견적, 나머지는 말로 만들기 작업) */
    push(type: EventType) {
      send(
        type === 'QUOTE_UPDATED' ? 'quotes' : 'model-jobs',
        `data: {"type":"${type}"}\n\n`,
      );
    },
    /** 견적 신호의 연결 유지 주석 줄(`: ping`, 30초마다)을 보낸다 */
    ping(kind: StreamKind = 'quotes') {
      send(kind, ': ping\n\n');
    },
    /** 서버가 가장 최근 연결을 닫는다. kind를 주면 그 종류에서 */
    close(kind?: StreamKind) {
      const stream = latest(kind);
      if (!stream) return;
      stream.closed = true;
      stream.controller.close();
    },
    /** 열려 있는 연결 수. kind를 주면 그 종류만 */
    open: (kind?: StreamKind) => live(kind).length,
  };
}
