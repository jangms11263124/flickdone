import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, openEventStream, setAccessToken } from './index';
import { apiError, fakeBackend, json } from './test-backend';

/** 조각마다 그대로 흘려보내는 SSE 응답 (조각 경계가 줄 중간에 걸려도 읽어야 한다) */
function stream(...chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function handlers() {
  const messages: string[] = [];
  const onOpen = vi.fn();
  return {
    messages,
    onOpen,
    options: {
      onOpen,
      onMessage: (data: string) => messages.push(data),
      signal: new AbortController().signal,
    },
  };
}

beforeEach(() => setAccessToken('token'));
afterEach(() => vi.unstubAllGlobals());

describe('openEventStream', () => {
  it('토큰과 text/event-stream으로 열고, data 묶음을 하나씩 넘긴다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': () =>
        stream(
          'data: {"type":"PI',
          'NG"}\n\n: 주석은 건너뛴다\n',
          'data: {"type":"MODEL_JOB_UPDATED"}\r\n\r\n',
          'data: 첫 줄\ndata: 둘째 줄\n\n',
        ),
    });
    const { messages, onOpen, options } = handlers();

    await openEventStream('/model-jobs/mjb_1/events', options);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([
      '{"type":"PING"}',
      '{"type":"MODEL_JOB_UPDATED"}',
      '첫 줄\n둘째 줄',
    ]);
    expect(calls[0]?.headers.get('Authorization')).toBe('Bearer token');
    expect(calls[0]?.headers.get('Accept')).toBe('text/event-stream');
  });

  it('토큰이 만료됐으면 갱신한 뒤 한 번 다시 연다', async () => {
    setAccessToken('old');
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': (call) =>
        call.headers.get('Authorization') === 'Bearer new'
          ? stream('data: {"type":"PING"}\n\n')
          : apiError(401, 'UNAUTHORIZED'),
      'POST /api/v1/auth/refresh': () =>
        json(200, { accessToken: 'new', expiresIn: 900 }),
    });
    const { messages, options } = handlers();

    await openEventStream('/model-jobs/mjb_1/events', options);

    expect(messages).toEqual(['{"type":"PING"}']);
  });

  it('열지 못하면 ApiError를 던지고 onOpen을 부르지 않는다', async () => {
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': () => apiError(404, 'NOT_FOUND'),
    });
    const { onOpen, options } = handlers();

    const opening = openEventStream('/model-jobs/mjb_1/events', options);

    await expect(opening).rejects.toBeInstanceOf(ApiError);
    await expect(opening).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('빈 줄로 끝나지 않은 마지막 묶음은 버린다', async () => {
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': () =>
        stream('data: {"type":"PING"}\n\n', 'data: {"type":"MOD'),
    });
    const { messages, options } = handlers();

    await openEventStream('/model-jobs/mjb_1/events', options);

    expect(messages).toEqual(['{"type":"PING"}']);
  });

  it('본문 없는 응답은 열린 것으로 보지 않는다', async () => {
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': () =>
        new Response(null, { status: 200 }),
    });
    const { onOpen, options } = handlers();

    await expect(
      openEventStream('/model-jobs/mjb_1/events', options),
    ).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE' });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('\r\n이 두 조각에 걸쳐도 한 이벤트로 읽는다', async () => {
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/events': () =>
        stream('data: 첫 줄\r', '\ndata: 둘째 줄\r\n\r\n'),
    });
    const { messages, options } = handlers();

    await openEventStream('/model-jobs/mjb_1/events', options);

    expect(messages).toEqual(['첫 줄\n둘째 줄']);
  });

  it('주석 줄(: ping)만 와도 받은 것으로 알린다 (연결 감시, 견적 신호는 주석 줄로 연결을 유지한다)', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1/events': () =>
        stream(
          ': ping\n\n',
          ': ping\n\n',
          'data: {"type":"QUOTE_UPDATED"}\n\n',
        ),
    });
    const { messages, options } = handlers();
    const onActivity = vi.fn();

    await openEventStream('/quotes/Q-1/events', { ...options, onActivity });

    expect(onActivity).toHaveBeenCalledTimes(3);
    expect(messages).toEqual(['{"type":"QUOTE_UPDATED"}']);
  });
});
