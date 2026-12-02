import 'client-only'; // 로그인 토큰을 쓰는 연결이라 브라우저에서만 (access-token.ts 참고)
import { ApiError, UNEXPECTED_RESPONSE, isApiError } from './api-error';
import { withTokenRenewal } from './client';
import { readBody, send } from './http';

export type EventStreamHandlers = {
  /** 연결이 열렸을 때. 화면은 여기서 상태를 다시 조회한다 (그사이 놓친 신호를 메운다) */
  onOpen: () => void;
  /** `data:` 한 묶음 (여러 줄이면 줄바꿈으로 잇는다) */
  onMessage: (data: string) => void;
  /** 무엇이든 받았을 때 (주석 줄 `: ping` 포함). 연결이 살아 있는지 볼 때 쓴다 */
  onActivity?: () => void;
  signal: AbortSignal;
};

/**
 * 로그인이 필요한 SSE(`text/event-stream`)를 연다. 브라우저 EventSource는 Authorization 헤더를 붙일 수 없어 fetch로 읽는다.
 * 연결에 실패하면 ApiError를 던지고(토큰 만료면 갱신한 뒤 한 번 다시 연다), 서버가 연결을 닫으면 끝난다.
 * 닫힐 때 빈 줄로 끝나지 않은 마지막 묶음은 SSE 규칙대로 버린다.
 * 다시 연결 · 무신호 감시는 watchEventStream이 한다 (docs/api.md 14장 화면 규칙)
 */
export async function openEventStream(
  path: string,
  { onOpen, onMessage, onActivity, signal }: EventStreamHandlers,
): Promise<void> {
  const response = await withTokenRenewal(async (token) => {
    const headers = new Headers({ Accept: 'text/event-stream' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const opened = await send(path, { headers, signal });
    if (!opened.ok) await readBody(opened); // 에러 형식으로 ApiError를 던진다
    return opened;
  });
  // 본문이 없으면 열린 것으로 보지 않는다 (부르는 쪽이 실패로 세어 간격을 두고 다시 연다)
  if (!response.body) {
    throw new ApiError(
      response.status,
      UNEXPECTED_RESPONSE,
      '알 수 없는 응답입니다.',
    );
  }
  onOpen();

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const dispatch = () => {
    if (data.length > 0) onMessage(data.join('\n'));
    data = [];
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onActivity?.();
    buffer += decoder.decode(value, { stream: true });
    // 끝의 \r은 다음 조각의 \n과 짝일 수 있어 남겨 둔다
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line === '') dispatch();
      else if (line.startsWith('data:'))
        data.push(line.slice(5).replace(/^ /, ''));
      // 주석 줄(`:`)과 event · id · retry는 쓰지 않는다
    }
  }
}

/** 이만큼 아무것도(PING 이벤트 · `: ping` 주석 줄 포함) 받지 못하면 연결을 닫고 다시 연다 (서버 PING 30초, docs/api.md 14장 화면 규칙 ③) */
export const SILENCE_MS = 60_000;
/** 연결이 연달아 실패할 때 다시 여는 간격. 끝은 계속 그 간격 */
export const RECONNECT_MS = [1000, 3000, 10_000, 30_000];

/** 연달아 failures번(1부터) 실패했을 때 다시 시도할 때까지 기다릴 시간 */
export function backoffMs(failures: number) {
  return RECONNECT_MS[Math.min(failures - 1, RECONNECT_MS.length - 1)];
}

/** 다시 열어도 풀리지 않는 실패: 없거나 남의 것(404), 로그인 · 권한(401 · 403) */
export function isFatalStreamError(error: unknown) {
  return (
    isApiError(error) &&
    (error.status === 404 || error.status === 401 || error.status === 403)
  );
}

export type EventStreamWatch = {
  /** 연결이 열릴 때마다(다시 연결 포함). 화면은 여기서 다시 조회해 그사이 놓친 신호를 메운다 */
  onOpen: () => void;
  /** `data:` 한 묶음 */
  onMessage: (data: string) => void;
  /** 다시 열어도 풀리지 않는 실패(isFatalStreamError). 연결은 그만둔다 */
  onFatal?: (error: unknown) => void;
  /** 연결이 실패했다. failures는 연달은 실패 수(열리면 0부터 다시 센다). 뒤에서는 계속 다시 연다 */
  onFailure?: (error: unknown, failures: number) => void;
};

/**
 * SSE를 열어 두고 끊기면 다시 연다. 돌려준 함수를 부르면 닫는다(화면을 떠날 때).
 * - 서버가 닫으면 곧(RECONNECT_MS[0]) 다시 열고, 연결이 실패하면 간격을 늘려 다시 연다
 * - SILENCE_MS 동안 아무것도 받지 못하면 끊긴 줄 모르는 연결로 보고 닫은 뒤 바로 다시 연다
 * - 404 · 401 · 403이면 다시 열지 않는다(onFatal)
 * 말로 만들기 작업 신호(14장)와 견적 신호(5장 GET /quotes/{quoteNo}/events)가 함께 쓴다
 */
export function watchEventStream(
  path: string,
  handlers: EventStreamWatch,
): () => void {
  const controller = new AbortController();
  let stream: AbortController | null = null;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const close = () => {
    controller.abort();
    stream?.abort();
    clearTimeout(silence);
    clearTimeout(reconnect);
  };
  const watchSilence = () => {
    clearTimeout(silence);
    silence = setTimeout(() => stream?.abort(), SILENCE_MS);
  };
  const schedule = (ms: number) => {
    if (controller.signal.aborted) return;
    clearTimeout(silence);
    clearTimeout(reconnect);
    reconnect = setTimeout(connect, ms);
  };

  function connect() {
    const own = new AbortController();
    stream = own;
    watchSilence();
    openEventStream(path, {
      signal: own.signal,
      onOpen: () => {
        if (own.signal.aborted) return;
        failures = 0;
        watchSilence();
        handlers.onOpen();
      },
      onActivity: watchSilence,
      onMessage: (data) => {
        if (!own.signal.aborted) handlers.onMessage(data);
      },
    })
      // 서버가 연결을 닫았으면 곧 다시 연다
      .then(() => schedule(RECONNECT_MS[0]))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // 무신호로 직접 닫은 연결은 바로 다시 연다
        if (own.signal.aborted) {
          schedule(0);
          return;
        }
        if (isFatalStreamError(error)) {
          close();
          handlers.onFatal?.(error);
          return;
        }
        failures += 1;
        handlers.onFailure?.(error, failures);
        schedule(backoffMs(failures));
      });
  }

  connect();
  return close;
}
