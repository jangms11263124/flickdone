// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, countCalls, json } from '@/lib/api/test-backend';
import type { ModelJobCreate } from '../api/model-jobs-api';
import { createBody, initialDraft } from '../utils/plan-draft';
import { interpretation, modelJob } from '../utils/test-model-job';
import { sseBackend } from '../utils/test-sse';
import { useTextToModel } from './use-text-to-model';

const INTERPRET = 'POST /api/v1/model-jobs/interpret';
const CREATE = 'POST /api/v1/model-jobs';

const body = (): ModelJobCreate =>
  createBody(interpretation(), initialDraft(interpretation()));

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
    let active = modelJob({ jobId: 'mjb_9', status: 'GPU_RUNNING' });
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

    // 다른 문장의 작업이어도 그 작업으로 가되, 이 카드의 글 · 해석은 붙이지 않는다
    active = modelJob({
      jobId: 'mjb_8',
      plan: {
        generative: {
          mode: 'GENERATE',
          promptEn: 'A different small robot toy.',
        },
        operations: [],
      },
    });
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
      text: '귀여운 키링 하얀 고양이',
      sourceFileId: null,
    });
    expect(result.current.state.step).toBe('confirm');
  });

  it('덧붙인 글이 500자를 넘으면 보내지 않고 오류만 보인다', async () => {
    const server = sseBackend({
      [INTERPRET]: () => json(200, interpretation()),
    });
    const { result } = renderHook(() => useTextToModel());
    await act(async () => {
      await result.current.interpret('아기 고양이 키링');
    });

    await act(async () => {
      await result.current.appendText('가'.repeat(500));
    });

    expect(countCalls(server.calls, INTERPRET)).toBe(1);
    expect(result.current.state.step).toBe('confirm');
    expect(result.current.interpretError).toBe('글을 더 짧게 써주세요.');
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
      draft: { size: '300', keyring: { enabled: true, hole: '4', band: '2' } },
    });
  });
});
