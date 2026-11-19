// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, countCalls, json } from '@/lib/api/test-backend';
import type { ModelJobCreate } from '../api/model-jobs-api';
import { createBody, initialDraft } from '../utils/plan-draft';
import {
  holeInterpretation,
  holeJob,
  interpretation,
  modelJob,
  succeededJob,
} from '../utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import { useTextToModel } from './use-text-to-model';

const INTERPRET = 'POST /api/v1/model-jobs/interpret';
const CREATE = 'POST /api/v1/model-jobs';

const body = (): ModelJobCreate =>
  createBody(interpretation(), initialDraft(interpretation()));

/** 접수한 생성형 단계가 받은 해석과 맞지 않음 (docs/api.md 14장, S15P31D110-258) */
const mismatch = () =>
  json(400, {
    error: {
      code: 'VALIDATION_FAILED',
      message: '요청 형식이 올바르지 않습니다',
      details: {
        fields: [
          {
            path: 'interpretationId',
            reason: '해석 결과와 다른 계획입니다. 문장을 다시 해석해 주세요',
          },
        ],
      },
    },
  });

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useTextToModel', () => {
  it('글을 해석해 확인 카드로, 올린 파일이 있으면 함께 보낸다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
    });
    const { result } = renderHook(() =>
      useTextToModel({ sourceFileId: 'fil_1' }),
    );

    await act(async () => {
      await result.current.interpret('아기 고양이 키링 만들어 줘');
    });

    expect(server.calls[0]?.body).toEqual({
      text: '아기 고양이 키링 만들어 줘',
      sourceFileId: 'fil_1',
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링 만들어 줘',
    });
  });

  it('되물음 · 하지 않는 요청은 답만 보이고, 다시 해석이 실패하면 보던 카드 그대로', async () => {
    let reply = true;
    sseBackend({
      [INTERPRET]: () =>
        reply
          ? json(
              200,
              interpretation({
                kind: 'NEEDS_CLARIFICATION',
                plan: null,
                questionsKo: ['어떤 동물인가요?'],
              }),
            )
          : apiError(503, 'AI_UNAVAILABLE'),
    });
    const { result } = renderHook(() => useTextToModel());

    await act(async () => {
      await result.current.interpret('귀여운 거');
    });
    expect(result.current.state.step).toBe('reply');

    reply = false;
    await act(async () => {
      await result.current.appendText('고양이');
    });
    expect(result.current.state).toMatchObject({
      step: 'reply',
      text: '귀여운 거',
    });
    expect(result.current.interpretError).toBe(
      '글을 읽지 못했어요. 다시 보내주세요.',
    );
  });

  it('하지 않는 요청(색) 뒤 입력창 글은 덧붙이지 않고 새로 해석한다 (되물음의 답만 덧붙인다)', async () => {
    let color = true;
    const server = sseBackend({
      [INTERPRET]: () =>
        json(
          200,
          color
            ? interpretation({
                kind: 'UNSUPPORTED',
                plan: null,
                warnings: [
                  {
                    code: 'COLOR_IS_MATERIAL',
                    message: '출력물 색은 재질 선택에서 정해요.',
                  },
                ],
              })
            : interpretation(),
        ),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('빨간색으로 만들어 줘');
    });
    expect(result.current.state.step).toBe('reply');

    color = false;
    await act(async () => {
      await result.current.send('아기 고양이 키링');
    });

    expect(server.calls[1]?.body).toEqual({
      text: '아기 고양이 키링',
      sourceFileId: null,
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링',
    });
  });

  it('처음 글 해석이 실패하면 처음으로, 다시 보내도 풀리지 않는 실패는 할 일을 알린다', async () => {
    sseBackend({ [INTERPRET]: () => apiError(429, 'RATE_LIMITED') });
    const { result } = renderHook(() => useTextToModel());

    await act(async () => {
      await result.current.interpret('고양이 키링');
    });

    expect(result.current.state.step).toBe('idle');
    expect(result.current.interpretError).toBe('잠시 후 다시 보내주세요.');
  });

  it('이대로 만들기: 멱등성 키와 함께 접수하고 작업을 따라간다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, modelJob()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    await act(async () => {
      await result.current.confirm(body());
    });

    expect(result.current.state).toMatchObject({ step: 'job', jobId: 'mjb_1' });
    expect(result.current.tracked.job?.status).toBe('WAITING_GPU');
    const create = server.calls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/model-jobs',
    );
    expect(create?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(create?.body).toEqual(body());
    await waitFor(() =>
      expect(
        countCalls(server.calls, 'GET /api/v1/model-jobs/mjb_1/events'),
      ).toBe(1),
    );
  });

  it('접수가 실패하면 확인 카드에 남고, 같은 본문을 다시 보내면 같은 키를 쓴다', async () => {
    let fail = true;
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () =>
        fail ? apiError(429, 'RATE_LIMITED') : json(202, modelJob()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    await act(async () => {
      await result.current.confirm(body());
    });
    expect(result.current.state.step).toBe('confirm');
    expect(result.current.createError).toBeTruthy();

    fail = false;
    await act(async () => {
      await result.current.confirm(body());
    });
    const keys = server.calls
      .filter((c) => `${c.method} ${c.path}` === CREATE)
      .map((c) => c.headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(result.current.createError).toBeNull();
  });

  it('다시 만들기: 실패한 작업의 계획으로 새 키 · 새 작업', async () => {
    const failed = modelJob({
      status: 'FAILED',
      failure: {
        code: 'GENERATION_FAILED',
        message: '',
        retryable: true,
        details: {},
      },
    });
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => json(202, modelJob({ jobId: 'mjb_2' })),
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(200, modelJob({ jobId: 'mjb_2' })),
    });
    const { result } = renderHook(() => useTextToModel());
    act(() => result.current.resume(failed));
    expect(result.current.tracked.job?.status).toBe('FAILED');

    await act(async () => {
      await result.current.retry();
    });

    expect(result.current.state).toMatchObject({ step: 'job', jobId: 'mjb_2' });
    expect(
      server.calls.find((c) => `${c.method} ${c.path}` === CREATE)?.body,
    ).toEqual({
      plan: failed.plan,
      output: failed.output,
    });
  });

  it('받은 해석과 맞지 않으면 처음 입력으로 돌아가 안내하고, 다시 보낸 글은 덧붙이지 않고 새로 해석한다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: mismatch,
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    let entered = true;
    await act(async () => {
      entered = await result.current.confirm(body());
    });

    expect(entered).toBe(false);
    expect(result.current.state).toEqual({ step: 'idle' });
    expect(result.current.interpretError).toBe('글을 다시 보내주세요.');
    // 확인 카드는 닫혔으므로 카드 문구로 두지 않는다
    expect(result.current.createError).toBeNull();

    await act(async () => {
      await result.current.send('아기 고양이 키링');
    });
    const interpretCalls = server.calls.filter(
      (c) => `${c.method} ${c.path}` === INTERPRET,
    );
    expect(interpretCalls).toHaveLength(2);
    expect(interpretCalls[1]?.body).toEqual({
      text: '아기 고양이 키링',
      sourceFileId: null,
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링',
    });
    expect(result.current.interpretError).toBeNull();
  });

  it('접수를 기다리는 동안 더 쓴 글을 해석하고 있으면, 해석과 맞지 않아도 그 해석이 이어받는다', async () => {
    // 접수 거절이 먼저, 더 쓴 글의 해석 응답이 나중에 온다
    let reject: () => void = () => {};
    let answer: () => void = () => {};
    let round = 0;
    sseBackend({
      [INTERPRET]: () =>
        round++ === 0
          ? json(200, interpretation())
          : new Promise<Response>((resolve) => {
              answer = () =>
                resolve(
                  json(200, interpretation({ interpretationId: 'int_2' })),
                );
            }),
      [CREATE]: () =>
        new Promise<Response>((resolve) => {
          reject = () => resolve(mismatch());
        }),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    let creating: Promise<boolean> = Promise.resolve(true);
    act(() => {
      creating = result.current.confirm(body());
    });
    let appending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      appending = result.current.appendText('꼬리는 위로');
    });
    expect(result.current.state.step).toBe('interpreting');
    await act(async () => {
      reject();
      await creating;
    });
    expect(result.current.state.step).toBe('interpreting');
    await act(async () => {
      answer();
      await appending;
    });

    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링 꼬리는 위로',
      interpretation: { interpretationId: 'int_2' },
    });
    expect(result.current.interpretError).toBeNull();
    expect(result.current.createError).toBeNull();
  });

  it('실패 카드의 다시 만들기가 해석과 맞지 않아도 처음 입력으로 돌아간다', async () => {
    const failed = modelJob({
      status: 'FAILED',
      failure: {
        code: 'GENERATION_FAILED',
        message: '',
        retryable: true,
        details: {},
      },
    });
    sseBackend({ [CREATE]: mismatch });
    const { result } = renderHook(() => useTextToModel());
    act(() => result.current.resume(failed));

    await act(async () => {
      await result.current.retry();
    });

    expect(result.current.state).toEqual({ step: 'idle' });
    expect(result.current.tracked.job).toBeNull();
    expect(result.current.interpretError).toBe('글을 다시 보내주세요.');
    expect(result.current.createError).toBeNull();
  });

  it('그만 만들기가 되면 확인 카드로 돌아가고, 확인 카드에서 더 쓴 글은 처음 글에 덧붙여 다시 해석한다', async () => {
    sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, modelJob()),
      'POST /api/v1/model-jobs/mjb_1/cancel': () =>
        json(
          200,
          modelJob({
            status: 'CANCELED',
            updatedAt: '2026-11-03T05:15:00.000Z',
          }),
        ),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });

    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링',
    });

    await act(async () => {
      await result.current.appendText('꼬리는 위로');
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링 꼬리는 위로',
    });
  });

  it('이미 진행 중인 작업이 있으면 그 작업으로 가고, 같은 문장일 때만 글 · 해석을 이어 붙인다', async () => {
    const active = modelJob({ jobId: 'mjb_9', status: 'GPU_RUNNING' });
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => apiError(409, 'MODEL_JOB_IN_PROGRESS'),
      'GET /api/v1/model-jobs/active': () => json(200, active),
      'GET /api/v1/model-jobs/mjb_9': () => json(200, active),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    await act(async () => {
      await result.current.confirm(body());
    });

    expect(result.current.state).toMatchObject({ step: 'job', jobId: 'mjb_9' });
    expect(result.current.createError).toBeNull();
    expect(countCalls(server.calls, 'GET /api/v1/model-jobs/active')).toBe(1);
  });

  it('다른 문장의 진행 중인 작업이면 그 작업으로 가되, 이 카드의 글 · 해석은 붙이지 않는다', async () => {
    const active = modelJob({
      jobId: 'mjb_8',
      plan: {
        generative: {
          mode: 'GENERATE',
          promptEn: 'A different small robot toy.',
        },
        operations: [],
      },
    });
    sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => apiError(409, 'MODEL_JOB_IN_PROGRESS'),
      'GET /api/v1/model-jobs/active': () => json(200, active),
      'GET /api/v1/model-jobs/mjb_8': () => json(200, active),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    expect(result.current.state).toEqual({ step: 'job', jobId: 'mjb_8' });
    expect(result.current.createError).toBeNull();
  });

  it('올린 파일을 고치면 원본 파일을 붙여 접수하고, 같은 틱에 두 번 보내도 해석은 한 번', async () => {
    const precise = interpretation({
      kind: 'PRECISE_EDIT',
      plan: {
        generative: null,
        operations: [{ op: 'HOLE', face: 'TOP', diameterMm: 5, through: true }],
      },
    });
    const server = sseBackend({
      [INTERPRET]: () => json(200, precise),
      [CREATE]: () =>
        json(202, modelJob({ kind: 'PRECISE_EDIT', status: 'WAITING_CPU' })),
      'GET /api/v1/model-jobs/mjb_1': () =>
        json(200, modelJob({ kind: 'PRECISE_EDIT', status: 'WAITING_CPU' })),
    });
    const { result } = renderHook(() =>
      useTextToModel({ sourceFileId: 'fil_1' }),
    );

    await act(async () => {
      await Promise.all([
        result.current.interpret('윗면에 5mm 구멍'),
        result.current.interpret('윗면에 5mm 구멍'),
      ]);
    });
    expect(countCalls(server.calls, INTERPRET)).toBe(1);

    await act(async () => {
      await result.current.confirm(createBody(precise, initialDraft(precise)));
    });
    expect(
      server.calls.find((c) => `${c.method} ${c.path}` === CREATE)?.body,
    ).toMatchObject({ sourceFileId: 'fil_1' });
  });

  it('되물음에 답하면 처음 글에 덧붙여 다시 해석한다', async () => {
    let round = 0;
    const server = sseBackend({
      [INTERPRET]: () =>
        json(
          200,
          round++ === 0
            ? interpretation({
                kind: 'NEEDS_CLARIFICATION',
                plan: null,
                questionsKo: ['어떤 동물인가요?'],
              })
            : interpretation(),
        ),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('귀여운 키링');
    });

    await act(async () => {
      await result.current.appendText('  하얀 고양이 ');
    });

    expect(server.calls[1]?.body).toEqual({
      text: '하얀 고양이',
      previousTexts: ['귀여운 키링'],
      sourceFileId: null,
    });
    // 합친 글로 다시 읽어도 말풍선은 보낸 차례대로 나눈다
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '귀여운 키링 하얀 고양이',
      parts: ['귀여운 키링', '하얀 고양이'],
    });

    await act(async () => {
      await result.current.appendText('꼬리는 위로');
    });
    expect(server.calls[2]?.body).toMatchObject({
      text: '꼬리는 위로',
      previousTexts: ['귀여운 키링', '하얀 고양이'],
    });
    expect(result.current.state).toMatchObject({
      parts: ['귀여운 키링', '하얀 고양이', '꼬리는 위로'],
    });
  });

  it('앞 요청이 500자여도 다음 요청은 별도로 500자까지 보낸다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('나'.repeat(500));
    });

    await act(async () => {
      await result.current.appendText('가'.repeat(500));
    });

    expect(countCalls(server.calls, INTERPRET)).toBe(2);
    expect(result.current.state.step).toBe('confirm');
    expect(server.calls[1]?.body).toMatchObject({
      text: '가'.repeat(500),
      previousTexts: ['나'.repeat(500)],
    });
    await act(async () => {
      await result.current.appendText('가'.repeat(501));
    });
    expect(countCalls(server.calls, INTERPRET)).toBe(2);
    expect(result.current.interpretError).toBe('한 번에 500자까지 보내주세요.');
  });

  it('첫 요청도 501자면 보내지 않고, 500자로 고친 뒤 보낼 수 있다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.send('가'.repeat(501));
    });
    expect(countCalls(server.calls, INTERPRET)).toBe(0);
    expect(result.current.state.step).toBe('idle');
    await act(async () => {
      await result.current.send('가'.repeat(500));
    });
    expect(countCalls(server.calls, INTERPRET)).toBe(1);
    expect(result.current.interpretError).toBeNull();
  });

  it('되물음도 500자씩 따로 받고 누적 이력 보호 한도는 별도로 안내한다', async () => {
    const server = sseBackend({
      [INTERPRET]: () =>
        json(
          200,
          interpretation({
            kind: 'NEEDS_CLARIFICATION',
            plan: null,
            questionsKo: ['어떤 모양인가요?'],
          }),
        ),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.send('가'.repeat(500));
    });
    await act(async () => {
      await result.current.send('나'.repeat(500));
    });
    expect(server.calls[1]?.body).toMatchObject({
      text: '나'.repeat(500),
      previousTexts: ['가'.repeat(500)],
    });
    for (let i = 2; i < 40; i++) {
      await act(async () => {
        await result.current.send('수정');
      });
    }
    expect(countCalls(server.calls, INTERPRET)).toBe(40);
    await act(async () => {
      await result.current.send('다시 수정');
    });
    expect(countCalls(server.calls, INTERPRET)).toBe(40);
    expect(result.current.interpretError).toBe(
      '대화가 길어졌어요. 새로 시작해 주세요.',
    );
  });

  it('수치 고치기 · 그만 만들기: 고른 값이 그대로 있는 확인 카드로 돌아간다', async () => {
    const sized = modelJob({
      status: 'FAILED',
      output: { maxDimensionMm: 300, minWallMm: 0.6 },
      failure: {
        code: 'OUT_OF_BUILD_VOLUME',
        message: '',
        retryable: false,
        details: {},
      },
    });
    let created = false;
    sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => {
        if (created) return apiError(500, 'INTERNAL_ERROR');
        created = true;
        return json(202, sized);
      },
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    // 실패 카드의 '다시 만들기'도 실패해 문구가 남아 있어도
    await act(async () => {
      await result.current.retry();
    });
    expect(result.current.createError).not.toBeNull();

    act(() => result.current.editValues());

    // 확인 카드에는 그 문구를 옮기지 않는다
    expect(result.current.createError).toBeNull();

    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '아기 고양이 키링',
      draft: {
        size: '300',
        keyring: { kind: 'LOOP', enabled: true, hole: '4', band: '2' },
      },
    });
  });
});

describe('useTextToModel 정밀 편집', () => {
  it('기본은 확인 카드로 가고, 수치로 실패해 돌아오면 수치 고치기 카드', async () => {
    sseBackend({
      [INTERPRET]: () => json(200, holeInterpretation()),
      [CREATE]: () =>
        json(
          202,
          holeJob({
            status: 'FAILED',
            failure: {
              code: 'OPERATION_FAILED',
              message: '',
              retryable: false,
              details: { operationIndex: 0 },
            },
          }),
        ),
    });
    const { result } = renderHook(() =>
      useTextToModel({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.interpret('구멍 뚫어 줘');
    });
    expect(result.current.state.step).toBe('confirm');
    expect(result.current.preciseValues).toBe(false);

    await act(async () => {
      await result.current.confirm(
        createBody(holeInterpretation(), initialDraft(holeInterpretation())),
      );
    });
    act(() => result.current.editValues());

    expect(result.current.state).toMatchObject({
      step: 'confirm',
      from: { failure: { code: 'OPERATION_FAILED' } },
    });
    expect(result.current.preciseValues).toBe(true);
  });
});

describe('useTextToModel 결과 · 말로 고치기', () => {
  const shapeEdit = () =>
    interpretation({
      interpretationId: 'int_2',
      kind: 'SHAPE_EDIT',
      summaryKo: '꼬리를 위로 말아 올려요.',
      plan: {
        generative: { mode: 'SHAPE_EDIT', promptEn: 'Curl the tail up.' },
        operations: [],
      },
      warnings: [],
    });

  function editServer() {
    let created = 0;
    return sseBackend({
      [INTERPRET]: (call) =>
        json(
          200,
          (call.body as { sourceJobId?: string }).sourceJobId
            ? shapeEdit()
            : interpretation(),
        ),
      [CREATE]: () => {
        created += 1;
        return json(
          202,
          modelJob({
            jobId: `mjb_${created}`,
            kind: created === 1 ? 'GENERATE' : 'SHAPE_EDIT',
          }),
        );
      },
      'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(
          200,
          succeededJob({
            jobId: 'mjb_2',
            kind: 'SHAPE_EDIT',
            sourceJobId: 'mjb_1',
            plan: {
              generative: { mode: 'SHAPE_EDIT', promptEn: 'Curl the tail up.' },
              operations: [],
            },
          }),
        ),
      'GET /api/v1/model-jobs/mjb_3': () =>
        json(
          200,
          succeededJob({
            jobId: 'mjb_3',
            kind: 'SHAPE_EDIT',
            sourceJobId: 'mjb_1',
          }),
        ),
    });
  }

  it('다 만들면 처음 모양으로 남기고, 고른 모양을 원본으로 고쳐 수정 1을 붙인다', async () => {
    const server = editServer();
    const { result } = renderHook(() =>
      useTextToModel({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    expect(result.current.versions[0]).toMatchObject({
      text: '아기 고양이 키링',
      base: null,
    });
    expect(result.current.selected).toBe(0);

    // 결과가 있으면 입력창 글은 고른 모양을 고친다 (올린 파일 대신 그 작업이 원본)
    await act(async () => {
      await result.current.send('꼬리를 위로 말아 올려 줘');
    });
    const interpretCalls = server.calls.filter(
      (c) => `${c.method} ${c.path}` === INTERPRET,
    );
    expect(interpretCalls[1]?.body).toEqual({
      text: '꼬리를 위로 말아 올려 줘',
      sourceFileId: null,
      sourceJobId: 'mjb_1',
    });
    expect(result.current.state).toMatchObject({ step: 'confirm', base: 0 });

    // 확인 · 되물음 단계의 더 쓴 글은 같은 모양을 원본으로 덧붙여 다시 해석한다
    await act(async () => {
      await result.current.send('조금만');
    });
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '꼬리를 위로 말아 올려 줘 조금만',
      base: 0,
    });

    await act(async () => {
      await result.current.confirm(
        createBody(shapeEdit(), initialDraft(shapeEdit())),
      );
    });
    const createCalls = server.calls.filter(
      (c) => `${c.method} ${c.path}` === CREATE,
    );
    expect(createCalls[1]?.body).toMatchObject({ sourceJobId: 'mjb_1' });
    expect(createCalls[1]?.body).not.toHaveProperty('sourceFileId');

    await waitFor(() => expect(result.current.versions).toHaveLength(2));
    expect(result.current.versions[1]).toMatchObject({
      text: '꼬리를 위로 말아 올려 줘 조금만',
      base: 0,
    });
    expect(result.current.selected).toBe(1);
  });

  it('처음 모양을 고르면 다음 고치기는 처음 모양을 원본으로 한다', async () => {
    const server = editServer();
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    await act(async () => {
      await result.current.edit('꼬리를 위로');
    });
    await act(async () => {
      await result.current.confirm(
        createBody(shapeEdit(), initialDraft(shapeEdit())),
      );
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(2));

    act(() => result.current.select(0));
    expect(result.current.selected).toBe(0);
    act(() => result.current.select(7));
    expect(result.current.selected).toBe(0);

    await act(async () => {
      await result.current.edit('귀를 크게');
    });
    expect(server.calls.at(-1)?.body).toMatchObject({ sourceJobId: 'mjb_1' });
    expect(result.current.state).toMatchObject({ step: 'confirm', base: 0 });

    // 수정이 둘이 되면 처음 모양 · 가장 최근 수정만 고를 수 있다 (중간 수정 1은 고르지 않음)
    await act(async () => {
      await result.current.confirm(
        createBody(shapeEdit(), initialDraft(shapeEdit())),
      );
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(3));
    expect(result.current.selected).toBe(2);
    act(() => result.current.select(1));
    expect(result.current.selected).toBe(2);
    act(() => result.current.select(0));
    expect(result.current.selected).toBe(0);
  });

  it('만드는 동안 보낸 글은 해석하지 않고, 진행 중인 작업을 계속 따라간다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () =>
        json(200, modelJob({ status: 'GPU_RUNNING' })),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() =>
      expect(result.current.tracked.job?.status).toBe('GPU_RUNNING'),
    );

    let sent = true;
    await act(async () => {
      sent = await result.current.send('꼬리를 위로');
    });
    expect(sent).toBe(false);
    expect(result.current.state).toMatchObject({ step: 'job', jobId: 'mjb_1' });
    expect(result.current.interpretError).toBe('다 만든 뒤 다시 보내주세요.');
    expect(countCalls(server.calls, INTERPRET)).toBe(1);
  });

  it('고친 모양의 다시 만들기는 조회 응답에 원본 작업이 없어도 바탕 모양을 원본으로 보낸다', async () => {
    let created = 0;
    const server = sseBackend({
      [INTERPRET]: (call) =>
        json(
          200,
          (call.body as { sourceJobId?: string }).sourceJobId
            ? shapeEdit()
            : interpretation(),
        ),
      [CREATE]: () => {
        created += 1;
        return json(202, modelJob({ jobId: `mjb_${created}` }));
      },
      'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
      // 원본 작업(sourceJobId)을 돌려주지 않는 응답
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(
          200,
          modelJob({
            jobId: 'mjb_2',
            kind: 'SHAPE_EDIT',
            status: 'FAILED',
            plan: {
              generative: { mode: 'SHAPE_EDIT', promptEn: 'Curl the tail up.' },
              operations: [],
            },
            output: { minWallMm: 0.6 },
            failure: {
              code: 'GENERATION_FAILED',
              message: '',
              retryable: true,
              details: {},
            },
          }),
        ),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    await act(async () => {
      await result.current.edit('꼬리를 위로');
    });
    await act(async () => {
      await result.current.confirm(
        createBody(shapeEdit(), initialDraft(shapeEdit())),
      );
    });
    await waitFor(() =>
      expect(result.current.tracked.job?.status).toBe('FAILED'),
    );

    await act(async () => {
      await result.current.retry();
    });
    const creates = server.calls.filter(
      (c) => `${c.method} ${c.path}` === CREATE,
    );
    expect(creates[2]?.body).toMatchObject({ sourceJobId: 'mjb_1' });
    expect(result.current.state).toMatchObject({ step: 'job', base: 0 });
  });

  it('고치는 중 새로 만들기로 해석돼 만든 모양은 바탕이 없다', async () => {
    let created = 0;
    sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => {
        created += 1;
        return json(202, modelJob({ jobId: `mjb_${created}` }));
      },
      'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(200, succeededJob({ jobId: 'mjb_2' })),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    await act(async () => {
      await result.current.edit('로봇 피규어로 새로 만들어줘');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(2));
    expect(result.current.versions[1]?.base).toBeNull();
  });

  it('되찾은 작업이 고른 모양을 고친 것이면 그 모양을 바탕으로 이어 본다', async () => {
    const editing = modelJob({
      jobId: 'mjb_7',
      kind: 'SHAPE_EDIT',
      status: 'GPU_RUNNING',
      sourceJobId: 'mjb_1',
    });
    sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
      [CREATE]: () => json(202, modelJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
      'GET /api/v1/model-jobs/mjb_7': () => json(200, editing),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));

    act(() => result.current.resume(editing));
    expect(result.current.state).toEqual({
      step: 'job',
      jobId: 'mjb_7',
      base: 0,
    });
  });

  it('고치기 접수가 해석과 맞지 않으면 다 만든 모양은 남기고, 다시 보낸 글로 고른 모양을 고친다', async () => {
    let created = 0;
    const server = sseBackend({
      [INTERPRET]: (call) =>
        json(
          200,
          (call.body as { sourceJobId?: string }).sourceJobId
            ? shapeEdit()
            : interpretation(),
        ),
      [CREATE]: () => {
        created += 1;
        return created === 1 ? json(202, modelJob()) : mismatch();
      },
      'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });
    await act(async () => {
      await result.current.confirm(body());
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    await act(async () => {
      await result.current.edit('꼬리를 위로');
    });

    await act(async () => {
      await result.current.confirm(
        createBody(shapeEdit(), initialDraft(shapeEdit())),
      );
    });

    expect(result.current.state).toEqual({ step: 'idle' });
    expect(result.current.interpretError).toBe('글을 다시 보내주세요.');
    expect(result.current.versions).toHaveLength(1);
    expect(result.current.selected).toBe(0);

    await act(async () => {
      await result.current.send('꼬리를 위로');
    });
    expect(server.calls.at(-1)?.body).toEqual({
      text: '꼬리를 위로',
      sourceFileId: null,
      sourceJobId: 'mjb_1',
    });
    expect(result.current.state).toMatchObject({ step: 'confirm', base: 0 });
  });

  it('모양이 없으면 edit는 보내지 않는다', async () => {
    const server = editServer();
    const { result } = renderHook(() => useTextToModel());
    let sent = true;
    await act(async () => {
      sent = await result.current.edit('꼬리를 위로');
    });
    expect(sent).toBe(false);
    expect(server.calls).toHaveLength(0);
  });
});
