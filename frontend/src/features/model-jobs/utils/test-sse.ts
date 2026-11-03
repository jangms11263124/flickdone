import { vi } from 'vitest';
import { fakeBackend, type BackendCall } from '@/lib/api/test-backend';

type Handler = Parameters<typeof fakeBackend>[0][string];

/**
 * 변경 신호(SSE)까지 흉내 내는 가짜 백엔드. `GET …/events`는 열린 채로 두고 push로 이벤트를 보낸다.
 * 실제 fetch처럼 요청을 끊으면(abort) 본문 읽기가 AbortError로 끝난다
 */
export function sseBackend(routes: Record<string, Handler>) {
  const encoder = new TextEncoder();
  const streams: {
    path: string;
    controller: ReadableStreamDefaultController<Uint8Array>;
    signal: AbortSignal | null;
  }[] = [];
  const calls: BackendCall[] = fakeBackend(routes);
  const inner = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    if (!url.pathname.endsWith('/events')) return inner(input, init);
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
    streams.push({ path: url.pathname, controller, signal });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const last = () => streams[streams.length - 1];
  return {
    calls,
    streams,
    /** 가장 최근 연결로 이벤트를 보낸다 */
    push(type: 'MODEL_JOB_UPDATED' | 'PING') {
      last()?.controller.enqueue(
        encoder.encode(`data: {"type":"${type}"}\n\n`),
      );
    },
    /** 서버가 가장 최근 연결을 닫는다 */
    close() {
      last()?.controller.close();
    },
    open: () => streams.filter((s) => !s.signal?.aborted).length,
  };
}
