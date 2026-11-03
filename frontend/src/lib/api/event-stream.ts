import 'client-only'; // 로그인 토큰을 쓰는 연결이라 브라우저에서만 (access-token.ts 참고)
import { ApiError, UNEXPECTED_RESPONSE } from './api-error';
import { withTokenRenewal } from './client';
import { readBody, send } from './http';

export type EventStreamHandlers = {
  /** 연결이 열렸을 때. 화면은 여기서 상태를 다시 조회한다 (그사이 놓친 신호를 메운다) */
  onOpen: () => void;
  /** `data:` 한 묶음 (여러 줄이면 줄바꿈으로 잇는다) */
  onMessage: (data: string) => void;
  signal: AbortSignal;
};

/**
 * 로그인이 필요한 SSE(`text/event-stream`)를 연다. 브라우저 EventSource는 Authorization 헤더를 붙일 수 없어 fetch로 읽는다.
 * 연결에 실패하면 ApiError를 던지고(토큰 만료면 갱신한 뒤 한 번 다시 연다), 서버가 연결을 닫으면 끝난다.
 * 닫힐 때 빈 줄로 끝나지 않은 마지막 묶음은 SSE 규칙대로 버린다.
 * 다시 연결 · 무신호 감시는 부르는 쪽이 정한다 (docs/api.md 14장 화면 규칙)
 */
export async function openEventStream(
  path: string,
  { onOpen, onMessage, signal }: EventStreamHandlers,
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
