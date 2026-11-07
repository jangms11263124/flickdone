// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, json } from '@/lib/api/test-backend';
import {
  HOLE_THROUGH,
  holeInterpretation,
  holeJob,
  interpretation,
  succeededHoleJob,
} from '../utils/test-model-job';
import { preciseBody, preciseDraft } from '../utils/precise-draft';
import { sseBackend } from '@/lib/api/test-sse';
import { useEditUploaded } from './use-edit-uploaded';

const INTERPRET = 'POST /api/v1/model-jobs/interpret';
const CREATE = 'POST /api/v1/model-jobs';

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const callsOf = (
  server: ReturnType<typeof sseBackend>,
  key: typeof INTERPRET | typeof CREATE,
) => server.calls.filter((c) => `${c.method} ${c.path}` === key);

/** 정밀 편집 해석 → 바로 접수 → 다 만든 수정 N */
function holeServer() {
  let created = 0;
  return sseBackend({
    [INTERPRET]: () => json(200, holeInterpretation()),
    [CREATE]: () => {
      created += 1;
      return json(202, holeJob({ jobId: `mjb_${created}` }));
    },
    'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededHoleJob()),
    'GET /api/v1/model-jobs/mjb_2': () =>
      json(200, succeededHoleJob({ jobId: 'mjb_2', sourceFileId: null })),
  });
}

describe('useEditUploaded', () => {
  it('정밀 편집은 확인 카드 없이 해석한 계획 그대로 원본 파일로 접수하고, 다 만들면 수정 1을 보인다', async () => {
    const server = holeServer();
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );
    expect(result.current.selected).toBe(0);

    await act(async () => {
      await result.current.send('윗면 가운데에 지름 5mm 구멍 끝까지 뚫어 줘');
    });

    expect(callsOf(server, INTERPRET)[0]?.body).toEqual({
      text: '윗면 가운데에 지름 5mm 구멍 끝까지 뚫어 줘',
      sourceFileId: 'fil_1',
    });
    expect(callsOf(server, CREATE)[0]?.body).toEqual({
      plan: { generative: null, operations: [HOLE_THROUGH] },
      sourceFileId: 'fil_1',
      interpretationId: 'int_hole',
    });
    expect(result.current.state).toMatchObject({ step: 'job', jobId: 'mjb_1' });

    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    expect(result.current.selected).toBe(1);
    expect(result.current.keyring).toBe(false);
  });

  it('원본을 고르면 원본을 고치고, 수정을 고르면 그 수정을 원본으로 고친다. 새 수정이 생기면 그 수정을 보인다', async () => {
    const server = holeServer();
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.send('구멍 뚫어 줘');
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(1));

    act(() => result.current.select(0));
    expect(result.current.selected).toBe(0);
    await act(async () => {
      await result.current.send('구멍 하나 더');
    });
    expect(callsOf(server, INTERPRET)[1]?.body).toEqual({
      text: '구멍 하나 더',
      sourceFileId: 'fil_1',
    });
    await waitFor(() => expect(result.current.versions).toHaveLength(2));
    // 원본에서 고친 수정은 바탕이 없다(원본 파일)
    expect(result.current.versions[1]?.base).toBeNull();
    expect(result.current.selected).toBe(2);

    // 중간 수정은 고를 수 없다
    act(() => result.current.select(1));
    expect(result.current.selected).toBe(2);

    await act(async () => {
      await result.current.send('구멍 하나 더');
    });
    expect(callsOf(server, INTERPRET)[2]?.body).toEqual({
      text: '구멍 하나 더',
      sourceFileId: null,
      sourceJobId: 'mjb_2',
    });
  });

  it('접수가 안 되면 접수 실패 문구와 함께 수치 고치기 카드로 남는다', async () => {
    sseBackend({
      [INTERPRET]: () => json(200, holeInterpretation()),
      [CREATE]: () => apiError(422, 'FILE_INVALID'),
    });
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );

    let sent = true;
    await act(async () => {
      sent = await result.current.send('구멍 뚫어 줘');
    });

    expect(sent).toBe(false);
    expect(result.current.state).toMatchObject({
      step: 'confirm',
      text: '구멍 뚫어 줘',
    });
    expect(result.current.preciseValues).toBe(true);
    expect(result.current.createError).toBe(
      '원본 파일을 쓸 수 없어요. 파일을 다시 올려주세요.',
    );
  });

  it('바로 접수가 해석과 맞지 않으면(S15P31D110-260) 수치 고치기 카드 대신 처음 입력으로 돌아간다', async () => {
    sseBackend({
      [INTERPRET]: () => json(200, holeInterpretation()),
      [CREATE]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'VALIDATION_FAILED',
            details: {
              fields: [{ path: 'interpretationId', reason: '다시 해석' }],
            },
          },
        }),
    });
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );

    await act(async () => {
      await result.current.send('구멍 뚫어 줘');
    });

    expect(result.current.state.step).toBe('idle');
    expect(result.current.preciseValues).toBe(false);
    expect(result.current.interpretError).toBe('글을 다시 보내주세요.');
    expect(result.current.createError).toBeNull();
  });

  it('바로 접수의 응답을 놓친 뒤 수치 고치기 카드로 같은 값을 다시 보내면 같은 멱등성 키를 쓴다', async () => {
    let lost = true;
    const server = sseBackend({
      [INTERPRET]: () => json(200, holeInterpretation()),
      [CREATE]: () => {
        if (lost) throw new TypeError('Failed to fetch');
        return json(202, holeJob());
      },
      'GET /api/v1/model-jobs/active': () =>
        new Response(null, { status: 204 }),
    });
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.send('구멍 뚫어 줘');
    });
    expect(result.current.preciseValues).toBe(true);

    lost = false;
    const ops = holeInterpretation().plan?.operations ?? [];
    await act(async () => {
      await result.current.confirm(
        preciseBody(ops, preciseDraft(ops), 'int_hole'),
      );
    });

    const keys = callsOf(server, CREATE).map((c) =>
      c.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('수치로 실패하면 수치 고치기 카드로 돌아가 실패한 작업의 계획 · 실패를 넘긴다', async () => {
    const failed = holeJob({
      status: 'FAILED',
      failure: {
        code: 'OPERATION_FAILED',
        message: '',
        retryable: false,
        details: { operationIndex: 0 },
      },
    });
    sseBackend({
      [INTERPRET]: () => json(200, holeInterpretation()),
      [CREATE]: () => json(202, holeJob()),
      'GET /api/v1/model-jobs/mjb_1': () => json(200, failed),
    });
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.send('구멍 뚫어 줘');
    });
    await waitFor(() =>
      expect(result.current.tracked.job?.status).toBe('FAILED'),
    );

    act(() => result.current.editValues());

    expect(result.current.state).toMatchObject({
      step: 'confirm',
      from: { jobId: 'mjb_1', failure: { code: 'OPERATION_FAILED' } },
    });
    expect(result.current.preciseValues).toBe(true);
  });

  it('형태 편집 · 되물음은 그대로 확인 카드 · 답 카드로', async () => {
    let shape = true;
    sseBackend({
      [INTERPRET]: () =>
        json(
          200,
          shape
            ? interpretation({
                kind: 'SHAPE_EDIT',
                plan: {
                  generative: { mode: 'SHAPE_EDIT', promptEn: 'Round edges.' },
                  operations: [],
                },
              })
            : interpretation({
                kind: 'UNSUPPORTED',
                plan: null,
                warnings: [
                  { code: 'COLOR_IS_MATERIAL', message: '색은 재질에서' },
                ],
              }),
        ),
    });
    const { result } = renderHook(() =>
      useEditUploaded({ sourceFileId: 'fil_1' }),
    );
    await act(async () => {
      await result.current.send('모서리를 둥글게');
    });
    expect(result.current.state.step).toBe('confirm');
    expect(result.current.preciseValues).toBe(false);

    shape = false;
    await act(async () => {
      await result.current.interpret('빨간색으로 바꿔 줘');
    });
    expect(result.current.state.step).toBe('reply');
  });
});
